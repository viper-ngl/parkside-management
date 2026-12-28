import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import cache from '@/utils/cache';
import prisma from '@/utils/database';
import { backendRequest } from '@/utils/parksideBackend';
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
              workspaceGroupId: true,
            },
          },

          workspaceMemberships: {
            select: {
              workspaceGroupId: true,
            },
          },

          workspaceBans: {
            select: {
              workspaceGroupId: true,
            },
          },
        },
      });

      let discordConnection: {
        discord_id: string;
        discord_username: string;
        discord_avatar: string | null;
        bloxlink_roblox_id?: string | null;
        bloxlink_roblox_username?: string | null;
        bloxlink_group_role?: string | null;
        bloxlink_group_rank?: number;
        bloxlink_status?: string;
      } | null = null;
      try {
        const linked = await backendRequest<{
          connection: {
            discord_id: string;
            discord_username: string;
            discord_avatar: string | null;
            bloxlink_roblox_id?: string | null;
            bloxlink_roblox_username?: string | null;
            bloxlink_group_role?: string | null;
            bloxlink_group_rank?: number;
            bloxlink_status?: string;
          } | null;
        }>('/portal/account-connections/discord/' + encodeURIComponent(userId.toString()), 'GET');
        discordConnection = linked.connection;
        if (!discordConnection && dbuser?.discordUser) {
          const legacy = dbuser.discordUser;
          const migrated = await backendRequest<{
            connection: {
              discord_id: string;
              discord_username: string;
              discord_avatar: string | null;
            };
          }>(
            '/portal/account-connections/discord/' + encodeURIComponent(userId.toString()),
            'PUT',
            {
              discord_id: legacy.discordUserId.toString(),
              discord_username: legacy.username,
              discord_avatar: legacy.avatar || null,
            },
          );
          discordConnection = migrated.connection;
          console.info(
            '[Account Connections] Migrated legacy Discord link to Parkside backend:',
            userId.toString(),
          );
        }
      } catch (error) {
        console.error('[Account Connections] Backend lookup failed:', error);
      }

      const bannedWorkspaceIds = new Set(
        dbuser?.workspaceBans.map((ban) => ban.workspaceGroupId) ?? [],
      );

      const ids = [
        ...new Set([
          ...(dbuser?.roles.map((role) => role.workspaceGroupId) ?? []),
          ...(dbuser?.workspaceMemberships.map((membership) => membership.workspaceGroupId) ?? []),
        ]),
      ].filter((id) => !bannedWorkspaceIds.has(id));

      const workspaceRows = ids.length
        ? await prisma.workspace.findMany({
            where: {
              groupId: {
                in: ids,
              },
            },

            select: {
              groupId: true,
              groupName: true,
              groupLogo: true,
              customName: true,
            },
          })
        : [];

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
            registered: true,
          },
        });
      } catch (err) {
        console.error('[User Sync]', err);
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
