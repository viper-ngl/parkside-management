import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import cache from '@/utils/cache';
import prisma from '@/utils/database';
import { getUsername, getThumbnail, getDisplayName } from '@/utils/userinfoEngine';
import type { NextApiResponse } from 'next';

type User = {
  userId: number;
  username: string;
  canMakeWorkspace: boolean;
  isOwner: boolean;
  displayname: string;
  thumbnail: string;
  registered: boolean;
  isFirstLogin: boolean;
  hasPassword?: boolean;
  birthdayDay?: number | null;
  birthdayMonth?: number | null;

  discordUser?: {
    discordUserId: string;
    username: string;
    avatar: string | null;
    bloxlinkRobloxId?: string | null;
    bloxlinkRobloxUsername?: string | null;
    bloxlinkGroupRole?: string | null;
    bloxlinkGroupRank?: number;
    bloxlinkStatus?: string;
  } | null;

  googleUser?: {
    username: string;
    avatar: string | null;
    email: string | null;
  } | null;
};

type Data = {
  success: boolean;
  error?: string;
  user?: User;
  workspaces?: {
    groupId: number;
    groupThumbnail: string;
    groupName: string;
  }[];
};

export default withAuth(handler);

export async function handler(req: AuthenticatedRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'GET') {
    return res.status(405).json({
      success: false,
      error: 'Method not allowed',
    });
  }

  const userId = req.auth.userId;

  const response = await cache.swr<Data>(
    `user:${userId}:profile:v2`,
    async () => {
      const robloxKey = `roblox:user:${userId}`;

      let roblox = await cache.get<{
        username: string;
        displayname: string;
        thumbnail: string;
      }>(robloxKey);

      if (!roblox) {
        const [username, displayname, thumbnail] = await Promise.all([
          getUsername(userId),
          getDisplayName(userId),
          Promise.resolve(getThumbnail(userId)),
        ]);

        roblox = {
          username,
          displayname,
          thumbnail,
        };

        await cache.set(robloxKey, roblox, 60 * 30);
      }

      const dbuser = await prisma.user.findUnique({
        where: {
          userid: userId,
        },

        select: {
          isOwner: true,
          registered: true,
          birthdayDay: true,
          birthdayMonth: true,
          isFirstLogin: true,

          info: {
            select: {
              passwordhash: true,
            },
          },

          // Read-only legacy source used once to move existing connections into MongoDB.
          discordUser: {
            select: {
              discordUserId: true,
              username: true,
              avatar: true,
            },
          },

          googleUser: {
            select: {
              username: true,
              avatar: true,
              email: true,
            },
          },

          roles: {
            select: {
              workspace: {
                select: {
                  groupId: true,
                  groupName: true,
                  groupLogo: true,
                  customName: true,
                },
              },
            },
          },

          workspaceMemberships: {
            select: {
              workspace: {
                select: {
                  groupId: true,
                  groupName: true,
                  groupLogo: true,
                  customName: true,
                },
              },
            },
          },

          workspaceBans: {
            select: {
              workspaceGroupId: true,
            },
          },
        },
      });

      const discordConnection: {
        discord_id: string;
        discord_username: string;
        discord_avatar: string | null;
        bloxlink_roblox_id?: string | null;
        bloxlink_roblox_username?: string | null;
        bloxlink_group_role?: string | null;
        bloxlink_group_rank?: number;
        bloxlink_status?: string;
      } | null = dbuser?.discordUser
        ? {
            discord_id: dbuser.discordUser.discordUserId.toString(),
            discord_username: dbuser.discordUser.username,
            discord_avatar: dbuser.discordUser.avatar,
          }
        : null;

      const bannedWorkspaceIds = new Set(
        dbuser?.workspaceBans.map((ban) => ban.workspaceGroupId) ?? [],
      );

      // Fetch workspace details through the already-loaded role and membership
      // relations. This avoids a second Prisma client and a separate database
      // round trip for every profile refresh.
      const workspaceRows = [
        ...(dbuser?.roles.map((role) => role.workspace) ?? []),
        ...(dbuser?.workspaceMemberships.map((membership) => membership.workspace) ?? []),
      ].filter((workspace, index, rows) => {
        if (bannedWorkspaceIds.has(workspace.groupId)) return false;
        return rows.findIndex((item) => item.groupId === workspace.groupId) === index;
      });

      const workspaces = workspaceRows.map((workspace) => ({
        groupId: workspace.groupId,
        groupThumbnail: workspace.groupLogo ?? '',
        groupName: workspace.customName ?? workspace.groupName ?? '',
      }));

      const result: Data = {
        success: true,

        user: {
          userId: Number(userId),
          username: roblox.username,
          displayname: roblox.displayname,
          thumbnail: roblox.thumbnail,

          canMakeWorkspace: dbuser?.isOwner ?? false,
          isOwner: dbuser?.isOwner ?? false,
          registered: dbuser?.registered ?? false,

          birthdayDay: dbuser?.birthdayDay ?? null,
          birthdayMonth: dbuser?.birthdayMonth ?? null,

          isFirstLogin: dbuser?.isFirstLogin ?? true,
          hasPassword: Boolean(dbuser?.info?.passwordhash),

          discordUser: discordConnection
            ? {
                discordUserId: discordConnection.discord_id,
                username: discordConnection.discord_username,
                avatar: discordConnection.discord_avatar,
                bloxlinkRobloxId: discordConnection.bloxlink_roblox_id || null,
                bloxlinkRobloxUsername: discordConnection.bloxlink_roblox_username || null,
                bloxlinkGroupRole: discordConnection.bloxlink_group_role || null,
                bloxlinkGroupRank: discordConnection.bloxlink_group_rank || 0,
                bloxlinkStatus: discordConnection.bloxlink_status || 'pending',
              }
            : null,

          googleUser: dbuser?.googleUser
            ? {
                username: dbuser.googleUser.username,
                avatar: dbuser.googleUser.avatar ?? null,
                email: dbuser.googleUser.email ?? null,
              }
            : null,
        },

        workspaces,
      };

      // Cloudflare Workers do not provide Node.js setImmediate. Keep this
      // lightweight profile sync inside the request so the Worker cannot throw
      // a ReferenceError after producing the response.
      try {
        await prisma.user.update({
          where: { userid: userId },
          data: {
            picture: roblox.thumbnail,
            username: roblox.username,
            displayName: roblox.displayname,
            registered: true,
          },
        });
      } catch (err) {
        const syncError = err as {
          name?: string;
          message?: string;
          code?: string;
          meta?: unknown;
          clientVersion?: string;
          stack?: string;
        };
        console.error('[User Sync]', {
          name: syncError?.name ?? 'UnknownError',
          message: syncError?.message ?? String(err),
          code: syncError?.code ?? null,
          meta: syncError?.meta ?? null,
          clientVersion: syncError?.clientVersion ?? null,
          stack: syncError?.stack ?? null,
        });
      }

      return result;
    },
    {
      freshFor: 30,
      staleFor: 300,
    },
  );

  return res.status(200).json(response);
}
