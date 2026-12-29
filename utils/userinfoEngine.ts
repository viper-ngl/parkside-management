import { getRobloxUserInfo, getRobloxUsername } from '@/utils/roblox';
import NodeCache from 'node-cache';
import prisma from '@/utils/database';

const cache = new NodeCache({ stdTTL: 300 });

const toNumber = (userId: number | bigint) => Number(userId);
const key = (prefix: string, userId: number) => `${prefix}:${userId}`;

async function getCachedUserInfo(userId: number) {
  const usernameKey = key('username', userId);
  const displayNameKey = key('displayname', userId);

  const cachedUsername = cache.get<string>(usernameKey);
  const cachedDisplayName = cache.get<string>(displayNameKey);

  if (cachedUsername !== undefined && cachedDisplayName !== undefined) {
    return { username: cachedUsername, displayName: cachedDisplayName };
  }

  // one api call for both username and display name
  const info = await getRobloxUserInfo(userId);
  cache.set(usernameKey, info.username);
  cache.set(displayNameKey, info.displayName);

  // The user table is the canonical profile store consumed by Management APIs
  // and staff-facing features. Persist successful Roblox lookups once so every
  // page reads the same username, display name, and avatar.
  if (
    info.username &&
    info.username !== 'Unknown User' &&
    /^\d{1,20}$/.test(String(userId))
  ) {
    try {
      const picture = getThumbnail(userId);
      await prisma.user.upsert({
        where: { userid: BigInt(userId) },
        create: {
          userid: BigInt(userId),
          username: info.username,
          displayName: info.displayName || info.username,
          picture,
          registered: true,
        },
        update: {
          username: info.username,
          displayName: info.displayName || info.username,
          picture,
          registered: true,
        },
      });
    } catch (error) {
      console.error('[Roblox Profile Sync] Could not persist profile:', error);
    }
  }

  return info;
}

export async function getUsername(userId: number | bigint): Promise<string> {
  return (await getCachedUserInfo(toNumber(userId))).username;
}

export async function getDisplayName(userId: number | bigint): Promise<string> {
  return (await getCachedUserInfo(toNumber(userId))).displayName;
}

export function getThumbnail(userId: number | bigint): string {
  return `/api/user/${Number(userId)}/avatar`;
}

export function clearUserCache(userId: number | bigint): void {
  const id = toNumber(userId);
  cache.del(key('username', id));
  cache.del(key('displayname', id));
}

export { getRobloxUsername };
