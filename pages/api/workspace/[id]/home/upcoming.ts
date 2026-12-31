import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import cache from '@/utils/cache';
import prisma from '@/utils/database';
import type { NextApiResponse } from 'next';

type Birthday = {
  userid: string;
  username: string;
  picture: string | null;
  birthdayDay: number | null;
  birthdayMonth: number | null;
  daysAway: number;
};

export default withAuth(async function handler(req: AuthenticatedRequest, res: NextApiResponse) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  const raw = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const workspaceGroupId =
    typeof raw === 'string' && raw.length > 0 && Number.isSafeInteger(Number(raw))
      ? Number(raw)
      : NaN;
  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0)
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });
  const daysRaw = Array.isArray(req.query.days) ? req.query.days[0] : req.query.days;
  const days =
    typeof daysRaw === 'string' && daysRaw.length > 0 && Number.isInteger(Number(daysRaw))
      ? Math.min(90, Math.max(1, Number(daysRaw)))
      : 7;

  try {
    const membership = await prisma.workspaceMember.findUnique({
      where: { workspaceGroupId_userId: { workspaceGroupId, userId: req.auth.userId } },
      select: { userId: true },
    });
    if (!membership)
      return res.status(403).json({ success: false, error: 'Not a workspace member' });

    const birthdays = await cache.swr<Birthday[]>(
      `workspace:${workspaceGroupId}:home:birthdays:${days}`,
      async () => {
        const rows = await prisma.workspaceMember.findMany({
          where: {
            workspaceGroupId,
            user: { birthdayDay: { not: null }, birthdayMonth: { not: null } },
          },
          select: {
            user: {
              select: {
                userid: true,
                username: true,
                picture: true,
                birthdayDay: true,
                birthdayMonth: true,
              },
            },
          },
        });

        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        return rows
          .flatMap(({ user }) => {
            const month = user.birthdayMonth ?? 0;
            const day = user.birthdayDay ?? 0;
            if (
              !Number.isInteger(month) ||
              !Number.isInteger(day) ||
              month < 1 ||
              month > 12 ||
              day < 1 ||
              day > 31
            )
              return [];
            let next = new Date(today.getFullYear(), month - 1, day);
            if (next.getMonth() !== month - 1 || next.getDate() !== day) return [];
            if (next < today) next = new Date(today.getFullYear() + 1, month - 1, day);
            const daysAway = Math.round((next.getTime() - today.getTime()) / 86400000);
            if (daysAway > days) return [];
            return [
              {
                userid: user.userid.toString(),
                username: user.username || user.userid.toString(),
                picture: user.picture,
                birthdayDay: user.birthdayDay,
                birthdayMonth: user.birthdayMonth,
                daysAway,
              },
            ];
          })
          .sort((a, b) => a.daysAway - b.daysAway);
      },
      { freshFor: 300, staleFor: 1800 },
    );

    return res.status(200).json({ success: true, birthdays });
  } catch (error: any) {
    console.error('[Upcoming] Failed to load workspace birthdays', {
      workspaceGroupId,
      code: error?.code ?? null,
      message: error?.message ?? String(error),
    });
    return res
      .status(503)
      .json({ success: false, error: 'Upcoming workspace events are temporarily unavailable.' });
  }
});
