import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import cache from '@/utils/cache';
import prisma from '@/utils/database';
import type { NextApiResponse } from 'next';

type RecentMember = {
  userid: string;
  username: string;
  picture: string | null;
  joinDate: string | null;
  introNote: string | null;
  introSong: string | null;
};

export default withAuth(async function handler(req: AuthenticatedRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const rawWorkspaceId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const workspaceGroupId =
    typeof rawWorkspaceId === 'string' && /^[1-9]\d*$/.test(rawWorkspaceId)
      ? Number(rawWorkspaceId)
      : NaN;
  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });
  }
  if (!req.auth.userId) {
    return res.status(401).json({ success: false, error: 'Not logged in' });
  }

  const rawDays = Array.isArray(req.query.days) ? req.query.days[0] : req.query.days;
  const days = rawDays ? Number.parseInt(rawDays, 10) : 7;
  const windowDays = Number.isInteger(days) && days > 0 && days <= 30 ? days : 7;

  try {
    const userId = BigInt(req.auth.userId);
    const userRoles = await prisma.role.findMany({
      where: { workspaceGroupId, members: { some: { userid: userId } } },
      select: { id: true },
    });

    if (userRoles.length > 0) {
      await prisma.workspaceMember.upsert({
        where: { workspaceGroupId_userId: { workspaceGroupId, userId } },
        create: { workspaceGroupId, userId, joinDate: new Date() },
        update: {},
      });
    }

    const members = await cache.swr<RecentMember[]>(
      `workspace:${workspaceGroupId}:home:new-members:${windowDays}`,
      async () => {
        const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
        const recent = await prisma.$queryRaw<
          Array<{
            userid: bigint;
            username: string | null;
            picture: string | null;
            joinDate: Date | null;
            introNote: string | null;
            introSong: string | null;
          }>
        >`
          SELECT u.userid, u.username, u.picture, wm."joinDate", wm."introNote", wm."introSong"
          FROM "workspaceMember" wm
          JOIN "user" u ON u.userid = wm."userId"
          WHERE wm."workspaceGroupId" = ${workspaceGroupId}
            AND wm."joinDate" >= ${cutoff}
          ORDER BY wm."joinDate" DESC
          LIMIT 50
        `;

        return recent.map((member) => ({
          userid: member.userid.toString(),
          username: member.username || member.userid.toString(),
          picture: member.picture,
          joinDate: member.joinDate?.toISOString() ?? null,
          introNote: member.introNote ?? null,
          introSong: member.introSong ?? null,
        }));
      },
      { freshFor: 15, staleFor: 60 },
    );

    return res.status(200).json({ success: true, members });
  } catch (error) {
    const prismaError = error as {
      code?: string;
      message?: string;
      meta?: unknown;
      stack?: string;
    };
    console.error('[Workspace New Members] Query failed:', {
      workspaceGroupId,
      code: prismaError?.code ?? null,
      message: prismaError?.message ?? String(error),
      meta: prismaError?.meta ?? null,
    });

    if (prismaError?.code === 'P2021' || prismaError?.code === 'P2022') {
      return res.status(503).json({
        success: false,
        error: 'The workspace database schema is out of date. Apply pending database migrations.',
      });
    }

    return res
      .status(500)
      .json({ success: false, error: 'Unable to load recent workspace members.' });
  }
});
