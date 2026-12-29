import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import cache from '@/utils/cache';
import prisma from '@/utils/database';
import { NextApiResponse } from 'next';

export default withAuth(handler);

export async function handler(req: AuthenticatedRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({
      success: false,
      error: 'Method not allowed',
    });
  }

  const cacheKey = `user:workspaces:${req.auth.userId}`;

  try {
    const data = await cache.swr(
      cacheKey,
      async () => {
        const user = await prisma.user.findFirst({
          where: {
            userid: req.auth.userId,
          },
          select: {
            workspaceMemberships: {
              select: {
                workspaceGroupId: true,
                workspace: {
                  select: {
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

        if (!user) {
          throw new Error('User not found');
        }

        const bannedWorkspaceIds = new Set(user.workspaceBans.map((ban) => ban.workspaceGroupId));

        return user.workspaceMemberships
          .filter((group) => !bannedWorkspaceIds.has(group.workspaceGroupId))
          .map((group) => ({
            groupId: group.workspaceGroupId,
            groupName: group.workspace.groupName,
            groupLogo: group.workspace.groupLogo,
            customName: group.workspace.customName,
          }));
      },
      {
        freshFor: 30,
        staleFor: 300,
      },
    );

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    const dbError = error as {
      name?: string;
      message?: string;
      code?: string;
      meta?: unknown;
      clientVersion?: string;
      stack?: string;
    };
    console.error('Workspace fetch error:', {
      name: dbError?.name ?? 'UnknownError',
      message: dbError?.message ?? String(error),
      code: dbError?.code ?? null,
      meta: dbError?.meta ?? null,
      clientVersion: dbError?.clientVersion ?? null,
      stack: dbError?.stack ?? null,
    });

    return res.status(500).json({
      success: false,
      error: 'Internal server error',
    });
  }
}
