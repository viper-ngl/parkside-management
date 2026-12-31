import cache from '@/utils/cache';
import prisma, { Session } from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

type Data = {
  success: boolean;
  error?: string;
  sessions?: (Session & { isLive?: boolean })[];
  nextSession?: Session & { isLive?: boolean };
};

export default withPermissionCheck(handler);

export async function handler(req: NextApiRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });

  const { startDate, endDate } = req.query;
  const workspaceId = Number(Array.isArray(req.query.id) ? req.query.id[0] : req.query.id);
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0)
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });

  const now = new Date();
  let todayStart: Date;
  let todayEnd: Date;

  if (startDate && endDate) {
    todayStart = new Date(startDate as string);
    todayEnd = new Date(endDate as string);
  } else {
    todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    todayEnd = new Date(now);
    todayEnd.setHours(23, 59, 59, 999);
  }

  if (
    !Number.isFinite(todayStart.getTime()) ||
    !Number.isFinite(todayEnd.getTime()) ||
    todayStart >= todayEnd
  )
    return res.status(400).json({ success: false, error: 'Invalid session date range' });

  try {
    const key = `workspace:${workspaceId}:home:active-sessions:${todayStart.getTime()}:${todayEnd.getTime()}`;
    const data = await cache.swr<Data>(
      key,
      async () => {
        const allSessions = await prisma.session.findMany({
          where: {
            sessionType: { workspaceGroupId: workspaceId },
            date: { gte: todayStart, lte: todayEnd },
          },
          include: {
            owner: { select: { username: true, picture: true, userid: true } },
            sessionType: { select: { name: true, statues: true } },
          },
          orderBy: { date: 'asc' },
          take: 50,
        });

        const activeSessions = allSessions
          .filter((session) => {
            const startTime = new Date(session.date);
            const endTime = new Date(startTime.getTime() + session.duration * 60000);
            return now >= startTime && now <= endTime;
          })
          .map((session) => ({ ...session, isLive: true }));

        let nextSession = null;
        if (activeSessions.length === 0) {
          nextSession = allSessions.find((session) => {
            const startTime = new Date(session.date);
            const endTime = new Date(startTime.getTime() + session.duration * 60000);
            return startTime > now || (now >= startTime && now <= endTime);
          });
          if (nextSession) nextSession = { ...nextSession, isLive: false };
        }

        return JSON.parse(
          JSON.stringify(
            {
              success: true,
              sessions: activeSessions,
              nextSession: nextSession ?? undefined,
            },
            (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
          ),
        ) as Data;
      },
      { freshFor: 10, staleFor: 45 },
    );

    return res.status(200).json(data);
  } catch (error) {
    console.error('[Workspace Active Sessions] Query failed:', {
      workspaceId,
      message: error instanceof Error ? error.message : String(error),
    });
    return res.status(503).json({ success: false, error: 'Unable to load active sessions.' });
  }
}
