import { setSessionCookie } from '@/utils/authCookies';
import cache from '@/utils/cache';
import prisma from '@/utils/database';
import { sendLoginAlertEmail } from '@/utils/emailEvents';
import { checkRateLimit, getClientIp, sendRateLimitExceeded } from '@/utils/rateLimit';
import { createSession } from '@/utils/session';
import { getUsername, getThumbnail, getDisplayName } from '@/utils/userinfoEngine';
import bcryptjs from 'bcryptjs';
import type { NextApiRequest, NextApiResponse } from 'next';
import * as noblox from 'noblox.js';

class RobloxLookupError extends Error {
  status: number;
  retryAfterSeconds: number;

  constructor(status: number, retryAfterSeconds = 60) {
    super(`Roblox username lookup failed with HTTP ${status}`);
    this.name = 'RobloxLookupError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function getRetryAfterSeconds(value: string | null): number {
  if (!value) return 60;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.ceil(seconds), 3600);
  }

  const date = Date.parse(value);
  if (Number.isFinite(date)) {
    return Math.max(1, Math.min(Math.ceil((date - Date.now()) / 1000), 3600));
  }

  return 60;
}

const ROBLOX_LOOKUP_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const ROBLOX_LOOKUP_COOLDOWN_KEY = 'roblox:username-lookup:cooldown';

async function readPersistentRobloxUserId(usernameKey: string): Promise<number | null> {
  try {
    const entry = await prisma.instanceConfig.findUnique({
      where: { key: `roblox:username:${usernameKey}` },
      select: { value: true },
    });

    if (!entry || !entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value)) {
      return null;
    }

    const value = entry.value as { userId?: unknown; expiresAt?: unknown };
    if (
      typeof value.userId !== 'number' ||
      !Number.isSafeInteger(value.userId) ||
      typeof value.expiresAt !== 'string' ||
      !Number.isFinite(Date.parse(value.expiresAt)) ||
      Date.parse(value.expiresAt) <= Date.now()
    ) {
      return null;
    }

    return value.userId;
  } catch (error) {
    console.warn('[Roblox] Persistent username cache read failed:', error);
    return null;
  }
}

async function writePersistentRobloxUserId(usernameKey: string, userId: number): Promise<void> {
  try {
    await prisma.instanceConfig.upsert({
      where: { key: `roblox:username:${usernameKey}` },
      create: {
        key: `roblox:username:${usernameKey}`,
        value: {
          userId,
          expiresAt: new Date(Date.now() + ROBLOX_LOOKUP_CACHE_TTL_MS).toISOString(),
        },
      },
      update: {
        value: {
          userId,
          expiresAt: new Date(Date.now() + ROBLOX_LOOKUP_CACHE_TTL_MS).toISOString(),
        },
      },
    });
  } catch (error) {
    console.warn('[Roblox] Persistent username cache write failed:', error);
  }
}

async function readRobloxLookupCooldown(): Promise<number> {
  try {
    const entry = await prisma.instanceConfig.findUnique({
      where: { key: ROBLOX_LOOKUP_COOLDOWN_KEY },
      select: { value: true },
    });

    if (!entry || !entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value)) {
      return 0;
    }

    const retryAt = (entry.value as { retryAt?: unknown }).retryAt;
    if (typeof retryAt !== 'string') return 0;

    const retryAtTimestamp = Date.parse(retryAt);
    if (!Number.isFinite(retryAtTimestamp)) return 0;

    return Math.max(0, Math.ceil((retryAtTimestamp - Date.now()) / 1000));
  } catch (error) {
    console.warn('[Roblox] Shared rate-limit state read failed:', error);
    return 0;
  }
}

async function writeRobloxLookupCooldown(retryAfterSeconds: number): Promise<void> {
  try {
    await prisma.instanceConfig.upsert({
      where: { key: ROBLOX_LOOKUP_COOLDOWN_KEY },
      create: {
        key: ROBLOX_LOOKUP_COOLDOWN_KEY,
        value: {
          retryAt: new Date(Date.now() + retryAfterSeconds * 1000).toISOString(),
        },
      },
      update: {
        value: {
          retryAt: new Date(Date.now() + retryAfterSeconds * 1000).toISOString(),
        },
      },
    });
  } catch (error) {
    console.warn('[Roblox] Shared rate-limit state write failed:', error);
  }
}

async function lookupRobloxUserId(username: string): Promise<number | null> {
  const response = await fetch('https://users.roblox.com/v1/usernames/users', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      usernames: [username.trim()],
      excludeBannedUsers: false,
    }),
  });

  const text = await response.text();

  if (!response.ok) {
    console.error('[Roblox] Username lookup failed:', {
      username,
      status: response.status,
      statusText: response.statusText,
      body: text,
    });

    throw new RobloxLookupError(
      response.status,
      getRetryAfterSeconds(response.headers.get('Retry-After')),
    );
  }

  let data: {
    data?: Array<{
      requestedUsername: string;
      hasVerifiedBadge: boolean;
      id: number;
      name: string;
      displayName: string;
    }>;
  };

  try {
    data = JSON.parse(text);
  } catch {
    console.error('[Roblox] Invalid JSON response:', text);
    throw new Error('Roblox returned invalid JSON');
  }

  return data.data?.[0]?.id ?? null;
}

async function getCachedGroupInfo(groupId: number) {
  const cacheKey = `roblox:group:${groupId}`;

  let cached = await cache.get<{
    logo: string;
    group: {
      name: string;
    };
  }>(cacheKey);

  if (cached) {
    return cached;
  }

  try {
    await new Promise((resolve) => setTimeout(resolve, 200));

    const [logo, group] = await Promise.all([
      noblox.getLogo(groupId, '420x420').catch(() => '/default-group-logo.svg'),

      noblox.getGroup(groupId).catch(() => ({
        name: `Group ${groupId}`,
      })),
    ]);

    cached = {
      logo,
      group: {
        name: group.name,
      },
    };

    await cache.set(cacheKey, cached, 900);

    return cached;
  } catch (error) {
    console.warn(`Failed to fetch group ${groupId}:`, error);

    return {
      logo: '/default-group-logo.svg',
      group: {
        name: `Group ${groupId}`,
      },
    };
  }
}

type User = {
  userId: number;
  username: string;
  displayname: string;
  thumbnail: string;
  isOwner: boolean;
};

type DatabaseUser = {
  info: { passwordhash: string } | null;
  roles: { workspaceGroupId: number }[];
  isOwner: boolean;
};

type DatabaseResponse = DatabaseUser | { error: string };

type Response = {
  success: boolean;
  error?: string;
  user?: User;
  workspaces?: {
    groupId: number;
    groupthumbnail: string;
    groupname: string;
  }[];
};

async function safeBcryptCompare(password: string, hash: string): Promise<boolean> {
  try {
    return await bcryptjs.compare(password, hash);
  } catch (error) {
    console.error('Error comparing passwords:', error);
    return false;
  }
}

async function handler(req: NextApiRequest, res: NextApiResponse<Response>) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: 'Method not allowed',
      });
    }

    if (!(await checkRateLimit(req, 'login', 30, 15 * 60_000))) {
      return sendRateLimitExceeded(res);
    }

    if (!req.body.username || !req.body.password) {
      return res.status(400).json({
        success: false,
        error: 'Username and password are required',
      });
    }

    const usernameKey = req.body.username.trim().toLowerCase();

    let id = await cache.get<number>(`roblox:id:${usernameKey}`);

    if (!id) {
      id = await readPersistentRobloxUserId(usernameKey);
      if (id) {
        await cache.set(`roblox:id:${usernameKey}`, id, 3600);
      }
    }

    if (!id) {
      const cooldownSeconds = await readRobloxLookupCooldown();
      if (cooldownSeconds > 0) {
        res.setHeader('Retry-After', String(cooldownSeconds));
        return res.status(503).json({
          success: false,
          error: 'Roblox is temporarily limiting requests. Please wait a moment and try again.',
        });
      }

      try {
        id = await lookupRobloxUserId(req.body.username);

        if (id) {
          await Promise.all([
            cache.set(`roblox:id:${usernameKey}`, id, 3600),
            writePersistentRobloxUserId(usernameKey, id),
          ]);
        }
      } catch (error) {
        console.error('[Roblox] Login username lookup failed:', {
          username: req.body.username,
          error,
        });

        if (error instanceof RobloxLookupError && error.status === 429) {
          await writeRobloxLookupCooldown(error.retryAfterSeconds);
          res.setHeader('Retry-After', String(error.retryAfterSeconds));
          return res.status(503).json({
            success: false,
            error: 'Roblox is temporarily limiting requests. Please wait a moment and try again.',
          });
        }

        return res.status(502).json({
          success: false,
          error:
            "We couldn't contact Roblox to verify your username. Please try again in a moment.",
        });
      }
    }

    if (!id) {
      return res.status(401).json({
        success: false,
        error: 'Invalid username or password',
      });
    }

    let user = await cache.get<DatabaseUser>(`login:user:${id}`);

    if (!user) {
      user = (await (async () => {
        try {
          // Neon HTTP cannot run Prisma's implicit transaction for nested relation reads.
          // Read each model independently so login remains compatible with the HTTP adapter.
          const account = await prisma.user.findUnique({
            where: { userid: BigInt(id) },
            select: { isOwner: true },
          });

          if (!account) return null;

          const [info, roles] = await Promise.all([
            prisma.userInfo.findUnique({
              where: { userid: BigInt(id) },
              select: { passwordhash: true },
            }),
            prisma.role.findMany({
              where: { members: { some: { userid: BigInt(id) } } },
              select: { workspaceGroupId: true },
            }),
          ]);

          return {
            info,
            roles,
            isOwner: account.isOwner,
          } as DatabaseUser;
        } catch (error: any) {
          console.error('Database error:', error);

          if (error?.name === 'PrismaClientInitializationError') {
            return {
              error: 'Database connection error',
            } as unknown as DatabaseUser;
          }

          throw error;
        }
      })()) as DatabaseUser | null;

      if (user && !('error' in user)) {
        await cache.set(`login:user:${id}`, user, 300);
      }
    }

    if (user && 'error' in user) {
      return res.status(503).json({
        success: false,
        error: 'Database service is temporarily unavailable. Please try again later.',
      });
    }

    if (!user || !user.info?.passwordhash) {
      return res.status(401).json({
        success: false,
        error: 'Invalid username or password',
      });
    }

    const valid = await safeBcryptCompare(req.body.password, user.info.passwordhash);

    if (!valid) {
      return res.status(401).json({
        success: false,
        error: 'Invalid username or password',
      });
    }

    const session = await createSession(BigInt(id), getClientIp(req), req.headers['user-agent']);

    setSessionCookie(res, session.token);

    const ip = getClientIp(req);
    const knownAddress = await prisma.authSession
      .findFirst({
        where: { userId: BigInt(id), ipAddress: ip, NOT: { id: session.id } },
        select: { id: true },
      })
      .catch(() => ({ id: 'unknown' }));

    if (!knownAddress) {
      await sendLoginAlertEmail(BigInt(id), {
        ip,
        userAgent: req.headers['user-agent'] ?? null,
      });
    }

    let username = await cache.get<string>(`roblox:username:${id}`);

    if (!username) {
      username = await getUsername(id);
      await cache.set(`roblox:username:${id}`, username, 3600);
    }

    let displayname = await cache.get<string>(`roblox:displayname:${id}`);

    if (!displayname) {
      displayname = await getDisplayName(id);
      await cache.set(`roblox:displayname:${id}`, displayname, 3600);
    }

    let thumbnail = await cache.get<string>(`roblox:thumbnail:${id}`);

    if (!thumbnail) {
      thumbnail = getThumbnail(id);
      await cache.set(`roblox:thumbnail:${id}`, thumbnail, 3600);
    }

    const tovyuser: User = {
      userId: id,
      username,
      displayname,
      thumbnail,
      isOwner: user.isOwner || false,
    };

    let roles: any[] = [];

    if (user.roles.length) {
      try {
        roles = await Promise.all(
          user.roles.map(async (role) => {
            const { logo, group } = await getCachedGroupInfo(role.workspaceGroupId);

            return {
              groupId: role.workspaceGroupId,
              groupThumbnail: logo,
              groupName: group.name,
            };
          }),
        );
      } catch (error) {
        console.error('Error fetching group information:', error);

        roles = user.roles.map((role) => ({
          groupId: role.workspaceGroupId,
          groupThumbnail: '/default-group-logo.svg',
          groupName: `Group ${role.workspaceGroupId}`,
        }));
      }
    }

    return res.status(200).json({
      success: true,
      user: tovyuser,
      workspaces: roles,
    });
  } catch (error) {
    console.error(
      'Login error:',
      error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : error,
    );

    return res.status(500).json({
      success: false,
      error: 'An unexpected error occurred during login',
    });
  }
}

export default handler;
