import { safeEqual } from '@/lib/security';
import { AuthenticatedRequest, AuthHandler, withAuth } from '@/lib/withAuth';
import * as cookie from 'cookie';
import type {
  NextApiRequest,
  NextApiResponse,
  NextApiHandler,
  GetServerSidePropsContext,
} from 'next';
import type * as Noblox from 'noblox.js';

let nobloxModule: Promise<typeof import('noblox.js')> | null = null;
async function loadNoblox() {
  nobloxModule ??= import('noblox.js');
  return nobloxModule;
}

import cache from './cache';
import { getConfig } from './configEngine';
import { validateCsrf } from './csrf';
import prisma from './database';
import { sendRankChangedEmail } from './emailEvents';
import { getSessionByToken } from './session';
import { getThumbnail } from './userinfoEngine';

const STAFF_MIN_RANK = Math.max(1, Number(process.env.STAFF_MIN_RANK || 170));
const permissionsCache = new Map<string, { data: any; timestamp: number; generation: number }>();
const permissionGenerations = new Map<number, number>();
const PERMISSIONS_CACHE_DURATION = 120000;
const MAX_PERMISSION_CACHE_ENTRIES = 5000;

function prunePermissionsCache(now: number): void {
  for (const [key, entry] of permissionsCache) {
    if (now - entry.timestamp >= PERMISSIONS_CACHE_DURATION) {
      permissionsCache.delete(key);
    }
  }

  while (permissionsCache.size > MAX_PERMISSION_CACHE_ENTRIES) {
    const oldestKey = permissionsCache.keys().next().value;
    if (oldestKey === undefined) break;
    permissionsCache.delete(oldestKey);
  }
}

function bumpWorkspaceGeneration(workspaceId: number): number {
  const generation = (permissionGenerations.get(workspaceId) ?? 0) + 1;
  permissionGenerations.set(workspaceId, generation);
  return generation;
}

export function invalidatePermissions(uid: bigint | number | string, workspaceId: number): void {
  bumpWorkspaceGeneration(workspaceId);
  permissionsCache.delete(`permissions_${uid}_${workspaceId}`);
}

export function invalidateWorkspacePermissions(workspaceId: number): void {
  bumpWorkspaceGeneration(workspaceId);
  const suffix = `_${workspaceId}`;
  for (const key of permissionsCache.keys()) {
    if (key.endsWith(suffix)) permissionsCache.delete(key);
  }
}

type MiddlewareData = {
  handler: NextApiHandler;
  next: any;
  permissions: string;
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function removeRoleFromUser(userid: bigint, roleId: string) {
  await prisma.user
    .update({
      where: { userid },
      data: { roles: { disconnect: { id: roleId } } },
    })
    .catch((err: any) =>
      console.error(`[update-group] Disconnect role ${roleId} from ${userid} failed:`, err),
    );
  await prisma.roleMember
    .deleteMany({ where: { roleId, userId: userid } })
    .catch((err: any) =>
      console.error(`[update-group] Delete RoleMember ${roleId}/${userid} failed:`, err),
    );
}

async function retryNobloxRequest<T>(
  fn: () => Promise<T>,
  maxRetries = 5,
  initialDelay = 1000,
): Promise<T> {
  let lastError: any;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      if (attempt > 0) {
        const delayMs = initialDelay * Math.pow(2, attempt - 1);
        console.log(
          `[retryNobloxRequest] Retrying after ${delayMs}ms (attempt ${attempt + 1}/${maxRetries})`,
        );
        await delay(delayMs);
      }

      return await fn();
    } catch (error: any) {
      lastError = error;
      // prevent rate limited requests from failing immediately (hopefully)
      const isRateLimitError =
        error?.statusCode === 429 ||
        error?.statusCode === 401 ||
        (error?.message && error.message.toLowerCase().includes('too many requests'));

      if (isRateLimitError && attempt < maxRetries - 1) {
        console.log(
          `[retryNobloxRequest] Rate limit hit, will retry (attempt ${attempt + 1}/${maxRetries})`,
        );
        continue;
      }

      if (!isRateLimitError || attempt === maxRetries - 1) {
        throw error;
      }
    }
  }

  throw lastError;
}

async function buildGroupCache(
  groupID: number,
  ranks: Noblox.Role[],
): Promise<Map<number, { robloxRoleId: number; username: string; picture: string }>> {
  const internalMap = new Map<
    number,
    { robloxRoleId: number; username: string; picture: string; _rank: number }
  >();

  const trackedRanks = ranks.filter((r) => r.rank !== 0);
  const apiKey = await getConfig('roblox_opencloud', groupID);

  for (const rank of trackedRanks) {
    let pageToken: string | undefined;

    do {
      await delay(250);

      const params = new URLSearchParams({
        maxPageSize: '100',
        filter: `role == 'groups/${groupID}/roles/${rank.id}'`,
      });
      if (pageToken) params.set('pageToken', pageToken);

      let response: Response;
      try {
        response = await retryNobloxRequest(() =>
          fetch(
            `https://apis.roblox.com/cloud/v2/groups/${groupID}/memberships?${params.toString()}`,
            {
              headers: {
                'x-api-key': apiKey.key,
              },
            },
          ).then((r) => {
            if (!r.ok) {
              const err: any = new Error(`Group memberships API returned ${r.status}`);
              err.statusCode = r.status;
              throw err;
            }
            return r;
          }),
        );
      } catch (err: any) {
        const msg: string = err?.message ?? '';
        if (
          err?.statusCode === 401 ||
          err?.statusCode === 403 ||
          msg.toLowerCase().includes('unauthorized') ||
          msg.toLowerCase().includes('forbidden')
        ) {
          throw new Error(
            `Auth failure fetching memberships for role ${rank.id} — API key may be invalid or expired: ${msg}`,
          );
        }
        console.warn(`[buildGroupCache] Failed to fetch memberships for role ${rank.id}:`, err);
        break;
      }

      const body = (await response.json()) as {
        groupMemberships: Array<{
          path: string;
          user: string;
          role: string;
        }>;
        nextPageToken?: string;
      };

      for (const membership of body.groupMemberships ?? []) {
        const userId = Number(membership.user?.split('/')[1]);
        if (!userId) continue;
        const existing = internalMap.get(userId);
        if (!existing || rank.rank > existing._rank) {
          internalMap.set(userId, {
            robloxRoleId: rank.id,
            username: '',
            picture: '',
            _rank: rank.rank,
          });
        }
      }

      pageToken = body.nextPageToken;
    } while (pageToken);
  }

  const userIds = Array.from(internalMap.keys());
  const bulkBatchSize = 100;

  for (let i = 0; i < userIds.length; i += bulkBatchSize) {
    const batch = userIds.slice(i, i + bulkBatchSize);

    await delay(300);

    try {
      const response = await retryNobloxRequest(() =>
        fetch('https://users.roblox.com/v1/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userIds: batch, excludeBannedUsers: false }),
        }).then((r) => {
          if (!r.ok) {
            const err: any = new Error(`Users API returned ${r.status}`);
            err.statusCode = r.status;
            throw err;
          }
          return r.json() as Promise<{
            data: Array<{ id: number; name: string }>;
          }>;
        }),
      );

      for (const user of response.data) {
        const entry = internalMap.get(user.id);
        if (entry) internalMap.set(user.id, { ...entry, username: user.name });
      }
    } catch (err) {
      console.warn(`[buildGroupCache] Bulk username fetch failed for batch at ${i}:`, err);
    }

    await delay(200);

    try {
      const ids = batch.join(',');
      const response = await retryNobloxRequest(() =>
        fetch(
          `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${ids}&size=180x180&format=Png&isCircular=false`,
        ).then((r) => {
          if (!r.ok) {
            const err: any = new Error(`Thumbnails API returned ${r.status}`);
            err.statusCode = r.status;
            throw err;
          }
          return r.json() as Promise<{
            data: Array<{
              targetId: number;
              state: string;
              imageUrl: string;
            }>;
          }>;
        }),
      );

      for (const item of response.data) {
        if (item.state !== 'Completed' || !item.imageUrl) continue;
        const entry = internalMap.get(item.targetId);
        if (entry) internalMap.set(item.targetId, { ...entry, picture: item.imageUrl });
      }
    } catch (err) {
      console.warn(`[buildGroupCache] Bulk avatar fetch failed for batch at ${i}:`, err);
    }
  }

  const userRoleMap = new Map<
    number,
    { robloxRoleId: number; username: string; picture: string }
  >();
  for (const [userId, { robloxRoleId, username, picture }] of internalMap) {
    userRoleMap.set(userId, { robloxRoleId, username, picture });
  }

  return userRoleMap;
}

export function withPermissionCheck(handler: AuthHandler, permission?: string | string[]) {
  return withAuth(async (req: AuthenticatedRequest, res: NextApiResponse) => {
    if (!validateCsrf(req, res)) {
      return res.status(403).json({
        success: false,
        error: 'CSRF validation failed. Invalid origin or referer.',
      });
    }

    const uid = req.auth.userId;
    if (!uid) return res.status(401).json({ success: false, error: 'Unauthorized' });

    const PLANETARY_CLOUD_URL = process.env.PLANETARY_CLOUD_URL;
    const PLANETARY_CLOUD_SERVICE_KEY = process.env.PLANETARY_CLOUD_SERVICE_KEY;
    const serviceKey = req.headers['x-planetary-cloud-service-key'];
    if (
      PLANETARY_CLOUD_URL &&
      PLANETARY_CLOUD_SERVICE_KEY &&
      typeof serviceKey === 'string' &&
      safeEqual(serviceKey, PLANETARY_CLOUD_SERVICE_KEY)
    ) {
      return handler(req, res);
    }

    const rawWorkspaceId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
    const workspaceId =
      typeof rawWorkspaceId === 'string' && /^[1-9]\d*$/.test(rawWorkspaceId)
        ? Number(rawWorkspaceId)
        : NaN;
    if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid workspace id' });
    }
    const cacheKey = `permissions_${uid}_${workspaceId}`;
    const now = Date.now();
    prunePermissionsCache(now);
    const generation = permissionGenerations.get(workspaceId) ?? 0;
    const cached = permissionsCache.get(cacheKey);

    if (
      cached &&
      cached.generation === generation &&
      now - cached.timestamp < PERMISSIONS_CACHE_DURATION
    ) {
      const cachedData = cached.data;
      if (cachedData.banned)
        return res.status(403).json({ success: false, error: 'Banned from this workspace' });
      if (cachedData.isAdmin) return handler(req, res);
      if (!permission) return handler(req, res);
      const permissions = Array.isArray(permission) ? permission : [permission];
      if (permissions.some((perm) => cachedData.permissions?.includes(perm)))
        return handler(req, res);
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const user = await prisma.user.findFirst({
      where: { userid: uid },
      select: {
        roles: {
          where: { workspaceGroupId: workspaceId },
          select: { permissions: true },
        },
        workspaceMemberships: {
          where: { workspaceGroupId: workspaceId },
          select: { isAdmin: true },
        },
        workspaceBans: {
          where: { workspaceGroupId: workspaceId },
          select: { id: true },
        },
      },
    });
    if (!user) return res.status(401).json({ success: false, error: 'Unauthorized' });

    const banned = user.workspaceBans.length > 0;
    if (banned)
      return res.status(403).json({ success: false, error: 'Banned from this workspace' });

    // Stale roles must not recreate membership; an existing workspaceMember is required.
    const membership = user.workspaceMemberships[0];
    if (!membership) return res.status(401).json({ success: false, error: 'Unauthorized' });

    const isAdmin = membership.isAdmin || false;
    const assignedPermissions = [...new Set(user.roles.flatMap((role) => role.permissions ?? []))];

    // Permissions are cumulative across every role assigned in this workspace.
    // A role change during this lookup invalidated the cache; do not republish stale data.
    if ((permissionGenerations.get(workspaceId) ?? 0) === generation) {
      permissionsCache.set(cacheKey, {
        data: { permissions: assignedPermissions, isAdmin, banned },
        timestamp: now,
        generation,
      });
      prunePermissionsCache(now);
    }

    if (isAdmin) return handler(req, res);
    if (!permission) return handler(req, res);

    const permissions = Array.isArray(permission) ? permission : [permission];
    if (permissions.some((perm) => assignedPermissions.includes(perm))) return handler(req, res);
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  });
}

export function withPermissionCheckSsr(
  handler: (context: GetServerSidePropsContext) => Promise<any>,
  permission?: string | string[],
) {
  return async (context: GetServerSidePropsContext) => {
    const { req, res, query } = context;

    // Read session token from cookie
    const cookies = cookie.parse(req.headers.cookie || '');
    const token = cookies.session_token;
    if (!token) return { redirect: { destination: '/login', permanent: false } };

    const session = await getSessionByToken(token);
    if (!session) return { redirect: { destination: '/login', permanent: false } };

    const uid = session.userId;

    (req as any).auth = { userId: uid, token };

    const PLANETARY_CLOUD_URL = process.env.PLANETARY_CLOUD_URL;
    const PLANETARY_CLOUD_SERVICE_KEY = process.env.PLANETARY_CLOUD_SERVICE_KEY;
    const serviceKey = req.headers['x-planetary-cloud-service-key'];
    if (
      PLANETARY_CLOUD_URL &&
      PLANETARY_CLOUD_SERVICE_KEY &&
      uid &&
      typeof serviceKey === 'string' &&
      safeEqual(serviceKey, PLANETARY_CLOUD_SERVICE_KEY)
    ) {
      return handler(context);
    }

    if (!query.id) return { redirect: { destination: '/', permanent: false } };

    const rawWorkspaceId = Array.isArray(query.id) ? query.id[0] : query.id;
    const workspaceId =
      typeof rawWorkspaceId === 'string' && /^[1-9]\d*$/.test(rawWorkspaceId)
        ? Number(rawWorkspaceId)
        : NaN;
    if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
      return { redirect: { destination: '/', permanent: false } };
    }
    const cacheKey = `permissions_${uid}_${workspaceId}`;
    const now = Date.now();
    prunePermissionsCache(now);
    const generation = permissionGenerations.get(workspaceId) ?? 0;
    const cached = permissionsCache.get(cacheKey);

    if (
      cached &&
      cached.generation === generation &&
      now - cached.timestamp < PERMISSIONS_CACHE_DURATION
    ) {
      const cachedData = cached.data;
      if (cachedData.banned) return { redirect: { destination: '/', permanent: false } };
      if (cachedData.isAdmin) return handler(context);
      if (!permission) return handler(context);
      const permissions = Array.isArray(permission) ? permission : [permission];
      if (permissions.some((perm) => cachedData.permissions?.includes(perm)))
        return handler(context);
      return { redirect: { destination: '/', permanent: false } };
    }

    const user = await prisma.user.findFirst({
      where: { userid: uid },
      select: {
        roles: {
          where: { workspaceGroupId: workspaceId },
          select: { permissions: true },
        },
        workspaceMemberships: {
          where: { workspaceGroupId: workspaceId },
          select: { isAdmin: true },
        },
        workspaceBans: {
          where: { workspaceGroupId: workspaceId },
          select: { id: true },
        },
      },
    });
    if (!user) return { redirect: { destination: '/', permanent: false } };

    if (user.workspaceBans.length > 0) {
      return { redirect: { destination: '/', permanent: false } };
    }

    // Stale roles must not recreate membership; an existing workspaceMember is required.
    const membership = user.workspaceMemberships[0];
    if (!membership) return { redirect: { destination: '/', permanent: false } };

    const isAdmin = membership.isAdmin || false;
    const assignedPermissions = [...new Set(user.roles.flatMap((role) => role.permissions ?? []))];

    if ((permissionGenerations.get(workspaceId) ?? 0) === generation) {
      permissionsCache.set(cacheKey, {
        data: { permissions: assignedPermissions, isAdmin, banned: false },
        timestamp: now,
        generation,
      });
      prunePermissionsCache(now);
    }

    if (isAdmin) return handler(context);
    if (!permission) return handler(context);

    const permissions = Array.isArray(permission) ? permission : [permission];
    const hasPermission = permissions.some((perm) => assignedPermissions.includes(perm));
    if (!hasPermission) return { redirect: { destination: '/', permanent: false } };

    return handler(context);
  };
}

export async function checkGroupRoles(groupID: number) {
  try {
    if (!Number.isSafeInteger(groupID) || groupID <= 0) {
      throw new Error(`Invalid groupID: ${groupID}`);
    }
    const safeGroupId = String(groupID);
    const encGID = encodeURIComponent(safeGroupId);

    console.log(`[update-group] Starting sync for group ${safeGroupId}`);
    const apiKey = await getConfig('roblox_opencloud', groupID);
    if (!apiKey?.key) {
      console.log(`No Roblox Open Cloud API key configured for workspace/group ${groupID}`);
      return;
    }
    let successful = true;

    try {
      const logoUrl = new URL('https://thumbnails.roblox.com/v1/groups/icons');
      logoUrl.searchParams.set('groupIds', safeGroupId);
      logoUrl.searchParams.set('size', '420x420');
      logoUrl.searchParams.set('format', 'Png');

      const groupUrl = new URL(`https://apis.roblox.com/cloud/v2/groups/${encGID}`);
      const [logoRes, groupRes] = await Promise.all([
        fetch(logoUrl.toString())
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch(groupUrl.toString(), {
          headers: { 'x-api-key': apiKey.key },
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      const logo = logoRes?.data?.[0]?.imageUrl ?? null;
      const group = groupRes ? { name: groupRes.displayName } : null;
      console.log(
        `[update-group] Fetched group info for ${groupID} - logo: ${!!logo}, group: ${!!group}`,
      );
      if (logo || group) {
        await prisma.workspace.update({
          where: { groupId: groupID },
          data: {
            ...(group && { groupName: group.name }),
            ...(logo && { groupLogo: logo }),
            lastSynced: new Date(),
          },
        });
        console.log(`[update-group] Updated group info cache for ${groupID}`);
      }
    } catch (err) {
      console.error(`[update-group] Failed to update group info cache:`, err);
      await prisma.workspace.update({
        where: {
          groupId: groupID,
        },
        data: {
          lastSyncedSuccessful: false,
        },
      });
    }

    try {
      const ownerRoles = await prisma.role.findMany({
        where: { workspaceGroupId: groupID, isOwnerRole: true },
        include: { members: true },
      });

      for (const ownerRole of ownerRoles) {
        console.log(
          `[update-group] Migrating ${ownerRole.members.length} users from owner role ${ownerRole.id}`,
        );

        let availableRoles = await prisma.role.findMany({
          where: { workspaceGroupId: groupID, id: { not: ownerRole.id } },
        });

        if (availableRoles.length === 0) {
          const fallback = await prisma.role.create({
            data: {
              workspaceGroupId: groupID,
              name: 'Default',
              permissions: [],
              groupRoles: [],
              isOwnerRole: false,
            },
          });
          availableRoles = [fallback];
          console.log(`[update-group] Created default fallback role for group ${groupID}`);
        }

        await Promise.allSettled(
          ownerRole.members.map((member) =>
            prisma.workspaceMember.upsert({
              where: {
                workspaceGroupId_userId: {
                  workspaceGroupId: groupID,
                  userId: member.userid,
                },
              },
              update: { isAdmin: true },
              create: {
                workspaceGroupId: groupID,
                userId: member.userid,
                joinDate: new Date(),
                isAdmin: true,
              },
            }),
          ),
        );

        const noblox = await loadNoblox();
        for (const member of ownerRole.members) {
          let targetRole = availableRoles[0];

          const userRank = await prisma.rank
            .findFirst({
              where: { userId: member.userid, workspaceGroupId: groupID },
            })
            .catch(() => null);

          if (userRank) {
            const rankId = Number(userRank.rankId);
            const matched = await retryNobloxRequest(() => noblox.getRole(groupID, rankId))
              .then((info) =>
                availableRoles.find((r) => (r.groupRoles ?? []).map(Number).includes(info.id)),
              )
              .catch(() => null);
            if (matched) targetRole = matched;
          }

          await prisma.user
            .update({
              where: { userid: member.userid },
              data: {
                roles: {
                  disconnect: { id: ownerRole.id },
                  connect: { id: targetRole.id },
                },
              },
            })
            .catch((err) =>
              console.error(`[update-group] Role swap failed for ${member.userid}:`, err),
            );
        }

        await prisma.role
          .delete({ where: { id: ownerRole.id } })
          .catch((err) =>
            console.error(`[update-group] Failed to delete owner role ${ownerRole.id}:`, err),
          );
      }

      if (ownerRoles.length > 0) {
        console.log(
          `[update-group] Migrated ${ownerRoles.length} owner roles to isAdmin for group ${groupID}`,
        );
      }
    } catch (err) {
      console.error(`[update-group] Failed to migrate owner roles:`, err);
      successful = false;
    }
    const rolesUrl = new URL(`https://apis.roblox.com/cloud/v2/groups/${encGID}/roles`);
    rolesUrl.searchParams.set('maxPageSize', '100');

    const rss: { id: number; rank: number; name: string }[] = [];
    let pageToken: string | undefined;

    do {
      if (pageToken) {
        rolesUrl.searchParams.set('pageToken', pageToken);
      } else {
        rolesUrl.searchParams.delete('pageToken');
      }

      const body = await retryNobloxRequest(async () => {
        const response = await fetch(rolesUrl.toString(), {
          headers: { 'x-api-key': apiKey.key },
        });

        if (!response.ok) {
          const error: any = new Error(`Roles API returned ${response.status}`);
          error.statusCode = response.status;
          throw error;
        }

        return response.json() as Promise<{
          groupRoles: Array<{
            id: string;
            rank: number;
            displayName: string;
          }>;
          nextPageToken?: string;
        }>;
      });

      if (!Array.isArray(body.groupRoles)) {
        throw new Error(`Invalid roles response for group ${groupID}; aborting sync`);
      }

      rss.push(
        ...body.groupRoles.map((role) => ({
          id: Number(role.id),
          rank: role.rank,
          name: role.displayName,
        })),
      );

      pageToken = body.nextPageToken || undefined;
    } while (pageToken);

    if (rss.length === 0) {
      throw new Error(`No roles returned for group ${groupID}; aborting sync`);
    }

    if (!rss) {
      console.log(`[update-group] No roles found for group ${groupID}, aborting.`);
      return;
    }

    const existingRoles = await prisma.role.findMany({
      where: {
        workspaceGroupId: groupID,
        isOwnerRole: false,
      },
      include: {
        members: true,
      },
    });

    // Neon HTTP mode does not support Prisma transactions; perform the
    // role refresh as ordered individual writes.
    await (async () => {
      for (const role of existingRoles) {
        for (const member of role.members) {
          await prisma.user.update({
            where: {
              userid: member.userid,
            },
            data: {
              roles: {
                disconnect: {
                  id: role.id,
                },
              },
            },
          });
        }

        await prisma.roleMember.deleteMany({
          where: {
            roleId: role.id,
          },
        });
      }

      await prisma.role.deleteMany({
        where: {
          workspaceGroupId: groupID,
          isOwnerRole: false,
        },
      });

      for (const [index, groupRole] of rss
        .filter((role) => role.name !== 'Guest')
        .sort((a, b) => a.rank - b.rank)
        .entries()) {
        await prisma.role.create({
          data: {
            workspaceGroupId: groupID,
            name: groupRole.name,
            groupRoles: [BigInt(groupRole.id)],
            permissions: [],
            position: index,
            isOwnerRole: false,
          },
        });
      }
    })();

    const [rs, config] = await Promise.all([
      prisma.role
        .findMany({
          where: { workspaceGroupId: groupID },
        })
        .catch((err) => {
          console.error(`[update-group] Failed to fetch workspace roles:`, err);
          return [] as Awaited<ReturnType<typeof prisma.role.findMany>>;
        }),
      getConfig('activity', groupID).catch(() => null),
    ]);

    const minTrackedRole = config?.role ?? 0;
    const trackedRanks = rss.filter((r) => r.rank >= minTrackedRole);

    console.log(
      `[update-group] Processing ${trackedRanks.length} tracked ranks for group ${groupID}`,
    );

    const userRoleMap = await buildGroupCache(groupID, trackedRanks).catch(() => {
      successful = false;
      return new Map<number, { robloxRoleId: number; username: string }>();
    });
    const [usersWithRoles, allRoleMembers] = await Promise.all([
      prisma.user.findMany({
        where: { roles: { some: { workspaceGroupId: groupID } } },
        include: {
          roles: { where: { workspaceGroupId: groupID } },
          ranks: { where: { workspaceGroupId: groupID } },
          workspaceMemberships: { where: { workspaceGroupId: groupID } },
        },
      }),
      prisma.roleMember.findMany({
        where: { role: { workspaceGroupId: groupID } },
      }),
    ]);

    const roleMemberIndex = new Map<string, (typeof allRoleMembers)[number]>();
    for (const rm of allRoleMembers) {
      roleMemberIndex.set(`${rm.roleId}:${rm.userId}`, rm);
    }

    const usersInDbIndex = new Map(usersWithRoles.map((u) => [Number(u.userid), u]));

    const existingMemberIds = new Set(
      (
        await prisma.workspaceMember.findMany({
          where: { workspaceGroupId: groupID },
          select: { userId: true },
        })
      ).map((member) => Number(member.userId)),
    );

    console.log(
      `[update-group] Loaded ${usersWithRoles.length} users and ${allRoleMembers.length} role memberships from DB`,
    );

    for (const [userId, { robloxRoleId, username }] of userRoleMap.entries()) {
      try {
        const workspaceRoles = rs.filter(
          (role) => !role.isOwnerRole && (role.groupRoles ?? []).map(Number).includes(robloxRoleId),
        );
        if (workspaceRoles.length === 0) continue;

        if (!existingMemberIds.has(userId)) continue;

        const roleConnections = workspaceRoles.map((role) => ({ id: role.id }));

        console.log(
          `[update-group] Setting roles "${workspaceRoles.map((role) => role.name).join(', ')}" for user ${userId} (RID: ${robloxRoleId})`,
        );

        await prisma.user
          .upsert({
            where: { userid: BigInt(userId) },
            create: {
              userid: BigInt(userId),
              username,
              picture: getThumbnail(userId),
              roles: { connect: roleConnections },
            },
            update: {
              username,
              roles: {
                connect: roleConnections,
              },
            },
          })
          .catch((err) => {
            console.error(`[update-group] Upsert failed for ${userId}:`, err);
            successful = false;
          });

        await prisma.workspaceMember
          .upsert({
            where: {
              workspaceGroupId_userId: {
                workspaceGroupId: groupID,
                userId: BigInt(userId),
              },
            },
            update: {},
            create: {
              workspaceGroupId: groupID,
              userId: BigInt(userId),
              joinDate: new Date(),
            },
          })
          .catch((err) => {
            console.error(`[update-group] WorkspaceMember upsert failed for ${userId}:`, err);
            successful = false;
          });

        await prisma.rank
          .upsert({
            where: {
              userId_workspaceGroupId: {
                userId: BigInt(userId),
                workspaceGroupId: groupID,
              },
            },
            update: { rankId: BigInt(robloxRoleId) },
            create: {
              userId: BigInt(userId),
              workspaceGroupId: groupID,
              rankId: BigInt(robloxRoleId),
            },
          })
          .catch((err) => {
            console.error(`[update-group] Rank upsert failed for ${userId}:`, err);
            successful = false;
          });
      } catch (err) {
        console.error(`[update-group] Error processing user ${userId}:`, err);
        successful = false;
      }
    }

    console.log(`[update-group] Starting role cleanup for group ${groupID}`);

    for (const user of usersWithRoles) {
      const membership = user.workspaceMemberships[0];
      if (membership?.isAdmin) {
        console.log(`[update-group] Skipping admin ${user.userid}`);
        continue;
      }

      const userId = Number(user.userid);
      const userRankData = userRoleMap.get(userId);

      if (userRankData) {
        await prisma.rank
          .upsert({
            where: {
              userId_workspaceGroupId: {
                userId: user.userid,
                workspaceGroupId: groupID,
              },
            },
            update: { rankId: BigInt(userRankData.robloxRoleId) },
            create: {
              userId: user.userid,
              workspaceGroupId: groupID,
              rankId: BigInt(userRankData.robloxRoleId),
            },
          })
          .catch((err) => {
            console.error(`[update-group] Rank update failed for ${user.userid}:`, err);
            successful = false;
          });
      }

      for (const userRole of user.roles) {
        if (userRole.isOwnerRole) continue;
        if (userRole.groupRoles === null || userRole.groupRoles === undefined) continue;

        const rm = roleMemberIndex.get(`${userRole.id}:${user.userid}`);
        const isManual = rm?.manuallyAdded ?? false;

        if (!userRankData) {
          if (isManual) {
            console.log(
              `[update-group] Keeping manual role "${userRole.name}" for absent user ${user.userid}`,
            );
            continue;
          }
          console.log(
            `[update-group] Removing auto role "${userRole.name}" from absent user ${user.userid}`,
          );
          await removeRoleFromUser(user.userid, userRole.id);
          continue;
        }

        if (userRole.groupRoles.length === 0) {
          if (isManual) continue;
          console.log(
            `[update-group] Removing unconfigured role "${userRole.name}" from ${user.userid}`,
          );
          await removeRoleFromUser(user.userid, userRole.id);
          continue;
        }

        const groupRoleIds = userRole.groupRoles.map((id: any) => Number(id));
        const qualifies = groupRoleIds.includes(userRankData.robloxRoleId);

        if (!qualifies) {
          if (isManual) {
            console.log(
              `[update-group] Keeping manual role "${userRole.name}" for ${user.userid} despite rank change`,
            );
            continue;
          }
          console.log(
            `[update-group] Removing role "${userRole.name}" from ${user.userid} — rank ${userRankData.robloxRoleId} not in [${groupRoleIds.join(', ')}]`,
          );
          await removeRoleFromUser(user.userid, userRole.id);

          const remainingValid = user.roles.filter(
            (r) =>
              !r.isOwnerRole && r.groupRoles && r.groupRoles.length > 0 && r.id !== userRole.id,
          );
          if (remainingValid.length === 0) {
            console.log(
              `[update-group] No valid roles left for ${user.userid} — clearing department memberships`,
            );
            await prisma.departmentMember
              .deleteMany({
                where: { workspaceGroupId: groupID, userId: user.userid },
              })
              .catch((err) => {
                console.error(`[update-group] Dept cleanup failed for ${user.userid}:`, err);
                successful = false;
              });
          }
        }
      }
    }

    console.log(`[update-group] ${successful ? 'Completed' : 'Failed'} sync for group ${groupID}`);

    await prisma.workspace.update({
      where: {
        groupId: groupID,
      },
      data: {
        lastSyncedSuccessful: successful,
      },
    });

    return await prisma.role.findMany({
      where: {
        workspaceGroupId: groupID,
      },
      orderBy: {
        position: 'asc',
      },
    });
  } catch (err) {
    console.error(`[update-group] Fatal error syncing group ${groupID}:`, err);
    await prisma.workspace.update({
      where: {
        groupId: groupID,
      },
      data: {
        lastSyncedSuccessful: false,
      },
    });
    throw err;
  }
}

export async function syncGroupMembers(
  groupID: number,
  minimumStaffRank = STAFF_MIN_RANK,
): Promise<{
  added: number;
  updated: number;
  checked: number;
  departmentMembershipsAdded: number;
  warning?: string;
  unmappedRanks?: string[];
}> {
  if (!Number.isSafeInteger(groupID) || groupID <= 0) {
    throw new Error(`Invalid groupID: ${groupID}`);
  }
  if (!Number.isInteger(minimumStaffRank) || minimumStaffRank < 1 || minimumStaffRank > 255) {
    throw new Error('Invalid minimum staff rank.');
  }

  const roles = await prisma.role.findMany({
    where: { workspaceGroupId: groupID, isOwnerRole: false },
    include: { members: { select: { userid: true } } },
  });

  const normalizeRankName = (value: string) =>
    String(value || '')
      .normalize('NFKD')
      .replace(/[\\u0300-\\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .replace(/ies$/, 'y')
      .replace(/s$/, '');

  const orbitRoleByName = new Map<string, (typeof roles)[number]>();
  const orbitRoleByRobloxId = new Map<number, (typeof roles)[number][]>();
  for (const role of roles) {
    const normalizedName = normalizeRankName(role.name);
    if (normalizedName && !orbitRoleByName.has(normalizedName)) {
      orbitRoleByName.set(normalizedName, role);
    }
    for (const groupRoleId of role.groupRoles ?? []) {
      const id = Number(groupRoleId);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      const mappedRoles = orbitRoleByRobloxId.get(id) ?? [];
      if (!mappedRoles.some((mappedRole) => mappedRole.id === role.id)) {
        mappedRoles.push(role);
      }
      orbitRoleByRobloxId.set(id, mappedRoles);
    }
  }

  // Load the Roblox SDK only for explicit group synchronization. Importing it in
  // this shared permissions module bloats every Worker startup, including read-only APIs.
  const noblox = await loadNoblox();

  // Read the live Roblox rank catalogue first. Orbit mappings can become stale when
  // ranks are recreated, so recover an unmapped rank by an exact normalized name match.
  const robloxRoles = await noblox.getRoles(groupID);
  const trackedRanks: typeof robloxRoles = [];
  const newlyMappedByRole = new Map<string, bigint[]>();

  for (const robloxRole of robloxRoles) {
    const rankId = Number(robloxRole.id);
    const rankValue = Number(robloxRole.rank);
    if (!Number.isSafeInteger(rankId) || rankId <= 0 || rankValue === 0) continue;

    const normalizedName = normalizeRankName(robloxRole.name);
    const isDevelopmentTeam = ['developmentteam', 'developer', 'development'].includes(
      normalizedName,
    );
    const isExecutiveLeadership =
      rankValue >= 230 ||
      ['groupholder', 'storedirector', 'vicedirector', 'executiveleadership'].includes(
        normalizedName,
      );
    if (rankValue < minimumStaffRank && !isDevelopmentTeam && !isExecutiveLeadership) continue;

    let matchedRoles = orbitRoleByRobloxId.get(rankId) ?? [];
    if (matchedRoles.length === 0 && normalizedName) {
      const matchedRole = orbitRoleByName.get(normalizedName);
      if (matchedRole) {
        matchedRoles = [matchedRole];
        orbitRoleByRobloxId.set(rankId, matchedRoles);
        const mappedIds = newlyMappedByRole.get(matchedRole.id) ?? [];
        mappedIds.push(BigInt(rankId));
        newlyMappedByRole.set(matchedRole.id, mappedIds);
      }
    }
    if (matchedRoles.length === 0) continue;
    trackedRanks.push(robloxRole);
  }

  // Persist recovered mappings so the Orbit settings page and future syncs agree.
  for (const [roleId, discoveredIds] of newlyMappedByRole) {
    const role = roles.find((item) => item.id === roleId);
    if (!role) continue;
    const existingIds = new Set((role.groupRoles ?? []).map((id) => id.toString()));
    const additions = discoveredIds.filter((id) => !existingIds.has(id.toString()));
    if (!additions.length) continue;
    await prisma.role.update({
      where: { id: roleId },
      data: { groupRoles: { push: additions } },
    });
  }

  if (trackedRanks.length === 0) {
    const eligibleRanks = robloxRoles
      .filter((role) => {
        const rank = Number(role.rank);
        const name = normalizeRankName(role.name);
        return (
          rank > 0 &&
          (rank >= minimumStaffRank ||
            [
              'developmentteam',
              'developer',
              'development',
              'groupholder',
              'storedirector',
              'vicedirector',
              'executiveleadership',
            ].includes(name))
        );
      })
      .map((role) => String(role.name))
      .slice(0, 20);
    return {
      added: 0,
      updated: 0,
      checked: 0,
      departmentMembershipsAdded: 0,
      warning:
        'No eligible Roblox ranks are mapped to an Orbit role. Department synchronization will continue; map these ranks in workspace role settings to enable rank synchronization.',
      unmappedRanks: eligibleRanks,
    };
  }

  const userRoleMap = await buildGroupCache(groupID, trackedRanks);
  const normalizeDepartmentName = (value: string) =>
    String(value || '')
      .trim()
      .toLocaleLowerCase('en-US')
      .replace(/s$/, '');
  const rankNameByRobloxId = new Map(
    trackedRanks.map((role) => [Number(role.id), normalizeDepartmentName(role.name)]),
  );
  const departments = await prisma.department.findMany({
    where: { workspaceGroupId: groupID },
    select: { id: true, name: true },
  });
  const departmentByName = new Map(
    departments.map((department) => [normalizeDepartmentName(department.name), department]),
  );
  let departmentMembershipsAdded = 0;
  const bannedIds = new Set(
    (
      await prisma.workspaceBan.findMany({
        where: { workspaceGroupId: groupID },
        select: { userId: true },
      })
    ).map((ban) => Number(ban.userId)),
  );
  const userRows = [...userRoleMap.entries()].filter(([userId]) => !bannedIds.has(userId));
  const userIds = userRows.map(([userId]) => BigInt(userId));

  // Read existing role assignments once for the entire batch. The old implementation
  // performed a user lookup and several writes for every single Roblox member.
  const existingUsers = userIds.length
    ? await prisma.user.findMany({
        where: { userid: { in: userIds } },
        select: {
          userid: true,
          username: true,
          displayName: true,
          picture: true,
          roles: {
            where: { workspaceGroupId: groupID },
            select: { id: true },
          },
        },
      })
    : [];
  const existingById = new Map(existingUsers.map((user) => [user.userid.toString(), user]));

  let added = 0;
  let updated = 0;
  const roleRows: Array<{ roleId: string; userId: bigint }> = [];
  const membershipRows: Array<{ workspaceGroupId: number; userId: bigint }> = [];
  const departmentRows: Array<{ departmentId: string; workspaceGroupId: number; userId: bigint }> =
    [];
  const rankRows: Array<{ userId: bigint; rankId: bigint; workspaceGroupId: number }> = [];
  const userWriteRows: Array<{
    userid: bigint;
    username: string;
    displayName: string;
    picture: string | null;
  }> = [];

  for (const [userId, { robloxRoleId, username, picture }] of userRows) {
    const workspaceRoles = orbitRoleByRobloxId.get(robloxRoleId) ?? [];
    if (!workspaceRoles.length) continue;

    const userKey = String(userId);
    const existing = existingById.get(userKey);
    const existingRoleIds = new Set((existing?.roles ?? []).map((role) => role.id));
    const missingRoles = workspaceRoles.filter((role) => !existingRoleIds.has(role.id));

    if (!existing) added += 1;
    else if (missingRoles.length) updated += 1;

    const normalizedUsername = username || existing?.username || `User ${userId}`;
    userWriteRows.push({
      userid: BigInt(userId),
      username: normalizedUsername,
      displayName: existing?.displayName || username || existing?.username || `User ${userId}`,
      picture: picture || existing?.picture || getThumbnail(userId) || null,
    });

    for (const role of workspaceRoles) {
      roleRows.push({ roleId: role.id, userId: BigInt(userId) });
    }

    membershipRows.push({ workspaceGroupId: groupID, userId: BigInt(userId) });

    const rankName = rankNameByRobloxId.get(robloxRoleId);
    const matchingDepartment = rankName ? departmentByName.get(rankName) : null;
    if (matchingDepartment) {
      departmentRows.push({
        departmentId: matchingDepartment.id,
        workspaceGroupId: groupID,
        userId: BigInt(userId),
      });
    }

    rankRows.push({
      userId: BigInt(userId),
      rankId: BigInt(robloxRoleId),
      workspaceGroupId: groupID,
    });
  }

  // All dynamic values are bound parameters; table and column names are fixed
  // constants. Keep each statement comfortably below PostgreSQL's parameter cap.
  const executeBulk = async (
    table: string,
    columns: string[],
    rows: unknown[][],
    conflict: string,
    update: string,
  ) => {
    const batchSize = 250;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const batch = rows.slice(offset, offset + batchSize);
      const values: unknown[] = [];
      const tuples = batch.map((row) => {
        const placeholders = row.map((value) => {
          values.push(value);
          return `$${values.length}`;
        });
        return `(${placeholders.join(', ')})`;
      });
      const sql = `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES ${tuples.join(', ')} ON CONFLICT ${conflict} ${update}`;
      await prisma.$executeRawUnsafe(sql, ...values);
    }
  };

  await executeBulk(
    'user',
    ['userid', 'username', 'displayName', 'picture'],
    userWriteRows.map((row) => [row.userid, row.username, row.displayName, row.picture]),
    '("userid")',
    'DO UPDATE SET "username" = EXCLUDED."username", "displayName" = CASE WHEN "user"."displayName" IS NULL OR "user"."displayName" = \'\' THEN EXCLUDED."displayName" ELSE "user"."displayName" END, "picture" = COALESCE(EXCLUDED."picture", "user"."picture")',
  );

  await executeBulk(
    'workspaceMember',
    ['workspaceGroupId', 'userId', 'joinDate'],
    membershipRows.map((row) => [row.workspaceGroupId, row.userId, new Date()]),
    '("workspaceGroupId", "userId")',
    'DO NOTHING',
  );

  await executeBulk(
    '_roleTouser',
    ['A', 'B'],
    roleRows.map((row) => [row.roleId, row.userId]),
    '("A", "B")',
    'DO NOTHING',
  );

  if (roleRows.length) {
    for (let offset = 0; offset < roleRows.length; offset += 500) {
      await prisma.roleMember.createMany({
        data: roleRows.slice(offset, offset + 500).map((row) => ({
          roleId: row.roleId,
          userId: row.userId,
          manuallyAdded: false,
        })),
        skipDuplicates: true,
      });
    }
  }

  for (let offset = 0; offset < departmentRows.length; offset += 500) {
    const result = await prisma.departmentMember.createMany({
      data: departmentRows.slice(offset, offset + 500),
      skipDuplicates: true,
    });
    departmentMembershipsAdded += result.count;
  }

  await executeBulk(
    'rank',
    ['userId', 'rankId', 'workspaceGroupId'],
    rankRows.map((row) => [row.userId, row.rankId, row.workspaceGroupId]),
    '("userId", "workspaceGroupId")',
    'DO UPDATE SET "rankId" = EXCLUDED."rankId"',
  );

  invalidateWorkspacePermissions(groupID);

  await prisma.workspace.update({
    where: { groupId: groupID },
    data: { lastSynced: new Date(), lastSyncedSuccessful: true },
  });

  return { added, updated, checked: userRoleMap.size, departmentMembershipsAdded };
}

export async function checkSpecificUser(userID: number | bigint) {
  const noblox = await loadNoblox();
  const ws = await prisma.workspace.findMany({});
  const bannedWorkspaces = new Set(
    (
      await prisma.workspaceBan.findMany({
        where: { userId: BigInt(userID) },
        select: { workspaceGroupId: true },
      })
    ).map((ban) => ban.workspaceGroupId),
  );
  for (const w of ws) {
    if (bannedWorkspaces.has(w.groupId)) continue;

    await delay(500); // Delay between workspace checks

    const rankId = await retryNobloxRequest(() =>
      noblox.getRankInGroup(w.groupId, Number(userID)),
    ).catch(() => null);
    await prisma.rank.upsert({
      where: {
        userId_workspaceGroupId: {
          userId: BigInt(userID),
          workspaceGroupId: w.groupId,
        },
      },
      update: {
        rankId: BigInt(rankId || 0),
      },
      create: {
        userId: BigInt(userID),
        workspaceGroupId: w.groupId,
        rankId: BigInt(rankId || 0),
      },
    });

    if (!rankId) continue;

    await delay(300);
    const rankInfo = await retryNobloxRequest(() => noblox.getRole(w.groupId, rankId)).catch(
      () => null,
    );
    if (!rankInfo) continue;
    const rank = rankInfo.id;

    if (!rank) continue;
    const matchedRoles = await prisma.role.findMany({
      where: {
        workspaceGroupId: w.groupId,
        isOwnerRole: false,
        groupRoles: {
          hasSome: [rank],
        },
      },
      orderBy: { position: 'asc' },
    });
    if (matchedRoles.length === 0) continue;
    const user = await prisma.user.findFirst({
      where: {
        userid: BigInt(userID),
      },
      include: {
        roles: {
          where: {
            workspaceGroupId: w.groupId,
          },
        },
      },
    });
    if (!user) continue;
    if (user.roles.some((assignedRole) => assignedRole.isOwnerRole)) {
      console.log(
        `[update-group] Skipping role update for user ${userID} - they have an owner role`,
      );
      continue;
    }

    const existingRoleIds = new Set(user.roles.map((assignedRole) => assignedRole.id));
    const rolesToConnect = matchedRoles.filter(
      (matchedRole) => !existingRoleIds.has(matchedRole.id),
    );
    if (rolesToConnect.length > 0) {
      await prisma.user.update({
        where: { userid: BigInt(userID) },
        data: {
          roles: {
            connect: rolesToConnect.map((matchedRole) => ({ id: matchedRole.id })),
          },
        },
      });
    }

    const previousRole = user.roles[0] ?? null;
    const primaryMatchedRole = matchedRoles[0];
    if (previousRole?.id !== primaryMatchedRole.id) {
      await sendRankChangedEmail(BigInt(userID), {
        workspaceGroupId: w.groupId,
        previousRoleName: previousRole?.name ?? null,
        newRoleName: primaryMatchedRole.name,
      });
    }
    await prisma.workspaceMember
      .upsert({
        where: {
          workspaceGroupId_userId: {
            workspaceGroupId: w.groupId,
            userId: BigInt(userID),
          },
        },
        update: {},
        create: {
          workspaceGroupId: w.groupId,
          userId: BigInt(userID),
          joinDate: new Date(),
        },
      })
      .catch((err: any) =>
        console.error(
          `[update-group] WorkspaceMember upsert failed for ${userID} in ${w.groupId}:`,
          err,
        ),
      );
  }
  const workspaces = await prisma.workspace.findMany({
    where: {
      members: {
        some: {
          userId: userID,
        },
      },
    },
  });

  return workspaces;
}

const ROLE_SYNC_THROTTLE_SECONDS = 3600;

export async function checkUserRolesOnLogin(userID: number | bigint): Promise<void> {
  try {
    const throttleKey = `roles:newsync:${userID}`;
    const alreadyRan = await cache.has(throttleKey);
    if (alreadyRan) {
      return;
    }

    await checkSpecificUser(userID);

    const invalidations = await Promise.allSettled([
      cache.del(`user:workspaces:${userID}`),
      cache.del(`user:${userID}:workspaces`),
      cache.del(`user:${userID}:profile`),
      cache.del(`login:user:${userID}`),
    ]);
    if (invalidations.some((result) => result.status === 'rejected')) {
      console.error(`[update-group] Cache invalidation failed for ${userID}`);
      return;
    }
    await cache.set(throttleKey, true, ROLE_SYNC_THROTTLE_SECONDS);
  } catch (err) {
    console.error(`[update-group] Role sync on login failed for ${userID}:`, err);
  }
}
