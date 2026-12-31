import { AuthenticatedRequest } from '@/lib/withAuth';
import cache from '@/utils/cache';
import { getConfig } from '@/utils/configEngine';
import prisma from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiResponse } from 'next';

type ActiveUser = {
  userId: number;
  username: string;
  picture: string;
};

type InactiveUser = {
  userId: number;
  username: string;
  reason: string;
  from: Date;
  to: Date;
  picture: string;
};

type TopStaff = {
  userId: number;
  username: string;
  ms: number;
  picture: string;
};

type ActivityUsers = {
  activeUsers: ActiveUser[];
  inactiveUsers: InactiveUser[];
  topStaff: TopStaff[];
};

type Data = {
  success: boolean;
  message?: ActivityUsers;
  error?: string;
};

type ActivityTotal = {
  userId: bigint;
  milliseconds: string;
};

export default withPermissionCheck(handler);

export async function handler(req: AuthenticatedRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  if (!req.auth.userId) {
    return res.status(401).json({ success: false, error: 'Not logged in' });
  }

  const rawWorkspaceId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const workspaceId =
    typeof rawWorkspaceId === 'string' && /^[1-9]\d*$/.test(rawWorkspaceId)
      ? Number(rawWorkspaceId)
      : NaN;
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });
  }

  try {
    const summaryMode = Array.isArray(req.query.summary)
      ? req.query.summary[0]
      : req.query.summary;

    if (summaryMode === 'notices') {
      const inactiveUsers = await cache.swr<InactiveUser[]>(
        'workspace:' + workspaceId + ':activity:notices:v1',
        async () => {
          const now = new Date();
          const notices = await prisma.inactivityNotice.findMany({
            where: {
              endTime: { gt: now },
              startTime: { lt: now },
              workspaceGroupId: workspaceId,
              approved: true,
              reviewed: true,
            },
            select: {
              userId: true,
              reason: true,
              startTime: true,
              endTime: true,
            },
          });

          if (notices.length === 0) return [];

          const userIds = [...new Set(notices.map((notice) => notice.userId))];
          const users = await prisma.user.findMany({
            where: { userid: { in: userIds } },
            select: { userid: true, username: true },
          });
          const usersById = new Map(users.map((user) => [user.userid, user]));

          return notices.map((notice) => {
            const userId = Number(notice.userId);
            return {
              userId,
              username: usersById.get(notice.userId)?.username || 'Unknown',
              reason: notice.reason,
              from: notice.startTime,
              to: notice.endTime!,
              picture: '/api/user/' + userId + '/avatar',
            };
          });
        },
        { freshFor: 30, staleFor: 30 },
      );

      return res.status(200).json({
        success: true,
        message: { activeUsers: [], inactiveUsers, topStaff: [] },
      });
    }

    const responseData = await cache.swr<ActivityUsers>(
      'workspace:' + workspaceId + ':activity:users:v2',
      async () => {
        const lastReset = await prisma.activityReset.findFirst({
          where: { workspaceGroupId: workspaceId },
          orderBy: { resetAt: 'desc' },
          select: { resetAt: true },
        });

        const startDate = lastReset?.resetAt || new Date('2025-01-01T00:00:00.000Z');
        const currentDate = new Date();
        const activityConfig = await getConfig('activity', workspaceId);
        const leaderboardRank = activityConfig?.leaderboardRole;
        const idleTimeEnabled = activityConfig?.idleTimeEnabled ?? true;

        // Aggregate historical activity in PostgreSQL. Loading complete
        // ActivitySession rows also loads chatLog JSON, which this dashboard
        // never uses and which can consume substantial Worker memory.
        const totals = await prisma.$queryRawUnsafe<ActivityTotal[]>(
          [
            'SELECT activity."userId", SUM(activity."effectiveMs")::text AS "milliseconds"',
            'FROM (',
            'SELECT "userId", GREATEST(0::numeric,',
            'EXTRACT(EPOCH FROM ("endTime" - "startTime")) * 1000 -',
            'CASE WHEN $1 THEN COALESCE("idleTime", 0)::numeric * 60000 ELSE 0::numeric END',
            ') AS "effectiveMs"',
            'FROM "ActivitySession"',
            'WHERE "workspaceGroupId" = $2 AND "startTime" >= $3 AND "startTime" <= $4',
            'AND "endTime" IS NOT NULL AND "archived" IS DISTINCT FROM TRUE',
            'UNION ALL',
            'SELECT "userId", "minutes"::numeric * 60000 AS "effectiveMs"',
            'FROM "ActivityAdjustment"',
            'WHERE "workspaceGroupId" = $5 AND "createdAt" >= $6 AND "createdAt" <= $7',
            'AND "archived" IS DISTINCT FROM TRUE',
            ') AS activity GROUP BY activity."userId"',
          ].join(' '),
          idleTimeEnabled,
          workspaceId,
          startDate,
          currentDate,
          workspaceId,
          startDate,
          currentDate,
        );

        const activeSession = await prisma.activitySession.findMany({
          where: {
            active: true,
            workspaceGroupId: workspaceId,
            archived: { not: true },
          },
          select: { userId: true },
        });

        const now = new Date();
        const inactiveSession = await prisma.inactivityNotice.findMany({
          where: {
            endTime: { gt: now },
            startTime: { lt: now },
            workspaceGroupId: workspaceId,
            approved: true,
            reviewed: true,
          },
          select: {
            userId: true,
            reason: true,
            startTime: true,
            endTime: true,
          },
        });

        const users = await prisma.user.findMany({
          where: {
            workspaceMemberships: {
              some: { workspaceGroupId: workspaceId },
            },
          },
          select: {
            userid: true,
            username: true,
            picture: true,
            ...(leaderboardRank
              ? {
                  ranks: {
                    where: { workspaceGroupId: workspaceId },
                    select: { rankId: true },
                  },
                }
              : {}),
          },
        });

        const usersById = new Map(users.map((user) => [user.userid, user]));
        const activeUsersById = new Map<number, ActiveUser>();

        for (const session of activeSession) {
          const userId = Number(session.userId);
          const user = usersById.get(session.userId);
          activeUsersById.set(userId, {
            userId,
            username: user?.username || 'Unknown',
            picture: '/api/user/' + userId + '/avatar',
          });
        }

        const activeUsers = [...activeUsersById.values()];
        const activeUserIds = new Set(activeUsersById.keys());
        const inactiveUsersByKey = new Map<string, InactiveUser>();

        for (const notice of inactiveSession) {
          const userId = Number(notice.userId);
          if (activeUserIds.has(userId)) continue;
          const key =
            userId + ':' + notice.startTime.getTime() + ':' + (notice.endTime?.getTime() ?? 0);
          const user = usersById.get(notice.userId);
          inactiveUsersByKey.set(key, {
            userId,
            reason: notice.reason,
            from: notice.startTime,
            to: notice.endTime!,
            username: user?.username || 'Unknown',
            picture: '/api/user/' + userId + '/avatar',
          });
        }

        const totalsByUserId = new Map<number, number>();
        for (const total of totals) {
          const userId = Number(total.userId);
          const milliseconds = Number(total.milliseconds);
          if (Number.isFinite(userId) && Number.isFinite(milliseconds)) {
            totalsByUserId.set(userId, milliseconds);
          }
        }

        const topStaff: TopStaff[] = [];
        for (const user of users) {
          const userId = Number(user.userid);
          const userRank = 'ranks' in user ? user.ranks?.[0]?.rankId : null;
          if (leaderboardRank && (!userRank || Number(userRank) < leaderboardRank)) continue;

          topStaff.push({
            userId,
            username: user.username || 'Unknown',
            ms: totalsByUserId.get(userId) ?? 0,
            picture: '/api/user/' + userId + '/avatar',
          });
        }

        topStaff.sort((a, b) => {
          if (b.ms !== a.ms) return b.ms - a.ms;
          return a.username.localeCompare(b.username);
        });

        return {
          activeUsers,
          inactiveUsers: [...inactiveUsersByKey.values()],
          topStaff,
        };
      },
      // Preserve the existing 30-second cache window without untracked
      // background work continuing after the response has completed.
      { freshFor: 30, staleFor: 30 },
    );

    return res.status(200).json({ success: true, message: responseData });
  } catch (error) {
    const prismaError = error as { code?: string; message?: string; meta?: unknown };
    console.error('[Activity Users] Failed to build workspace activity summary:', {
      workspaceId,
      code: prismaError?.code ?? null,
      message: prismaError?.message ?? String(error),
      meta: prismaError?.meta ?? null,
    });

    return res.status(503).json({
      success: false,
      error: 'Workspace activity data is temporarily unavailable.',
    });
  }
}
