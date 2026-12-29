import { withKey } from '@/lib/withAuth';
import prisma from '@/utils/database';
import type { NextApiRequest, NextApiResponse } from 'next';

export default withKey(handler);

const DEFAULT_HOURS_AHEAD = 24;
const MAX_HOURS_AHEAD = 24 * 30;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MAX_PAGE = 100;

function queryString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function boundedInteger(
  value: string | string[] | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = queryString(value);
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  return Math.min(max, Math.max(min, Number(raw)));
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });

  const workspaceRaw = queryString(req.query.id);
  const workspaceId = workspaceRaw && /^\d+$/.test(workspaceRaw) ? Number(workspaceRaw) : NaN;
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0)
    return res.status(400).json({ success: false, error: 'Missing or invalid workspace ID' });

  const endDate = queryString(req.query.endDate);
  const category = queryString(req.query.category);
  const startDate = queryString(req.query.startDate);
  const status = queryString(req.query.status);
  const hideClaimed = queryString(req.query.hideClaimed);
  const showClaimed = queryString(req.query.showClaimed);
  const summaryOnly = ['true', '1'].includes(
    String(queryString(req.query.summary) || '').toLowerCase(),
  );

  const hoursAhead = boundedInteger(req.query.hoursAhead, DEFAULT_HOURS_AHEAD, 1, MAX_HOURS_AHEAD);
  const page = boundedInteger(req.query.page, 1, 1, MAX_PAGE);
  const take = boundedInteger(req.query.limit, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  const skip = (page - 1) * take;

  const start = startDate ? new Date(startDate) : new Date();
  const end = endDate ? new Date(endDate) : new Date(start.getTime() + hoursAhead * 60 * 60 * 1000);

  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()))
    return res.status(400).json({ success: false, error: 'Invalid date format' });
  if (start >= end)
    return res.status(400).json({ success: false, error: 'startDate must be before endDate' });
  if (hideClaimed === 'true' && showClaimed === 'true')
    return res
      .status(400)
      .json({ success: false, error: 'hideClaimed and showClaimed cannot both be true' });
  if (status && !['scheduled', 'in-progress', 'ended', 'missed'].includes(status))
    return res.status(400).json({ success: false, error: 'Invalid status filter: ' + status });

  const now = new Date();
  const where: any = {
    sessionType: { workspaceGroupId: workspaceId },
    date: { gte: start, lte: end },
    archived: { not: true },
  };

  if (category) where.type = category;
  if (hideClaimed === 'true') where.users = { none: {} };
  else if (showClaimed === 'true') where.users = { some: {} };

  if (status === 'scheduled') {
    where.ended = null;
    where.startedAt = null;
    where.date.gte = now > start ? now : start;
  } else if (status === 'in-progress') {
    where.ended = null;
    where.startedAt = { not: null };
  } else if (status === 'ended') {
    where.ended = { not: null };
  } else if (status === 'missed') {
    where.ended = null;
    where.startedAt = null;
    where.date.lte = now < end ? now : end;
  }

  try {
    // Keep the public feed compact and bound every response to 100 sessions.
    const sessions = await prisma.session.findMany({
        where,
        select: {
          id: true,
          name: true,
          date: true,
          startedAt: true,
          ended: true,
          cancelled: true,
          cancellationReason: true,
          type: true,
          owner: { select: { userid: true, username: true, picture: true } },
          sessionType: {
            select: {
              id: true,
              name: true,
              description: true,
              gameId: true,
              slots: true,
            },
          },
          ...(summaryOnly
            ? { _count: { select: { users: true } } }
            : {
                users: {
                  select: {
                    slot: true,
                    roleID: true,
                    user: { select: { userid: true, username: true, picture: true } },
                  },
                },
                notes: {
                  select: {
                    id: true,
                    authorId: true,
                    content: true,
                    createdAt: true,
                    updatedAt: true,
                  },
                  take: 50,
                  orderBy: { createdAt: 'desc' as const },
                },
              }),
        },
        orderBy: { date: 'asc' },
        take,
        skip,
      });
    // The session-announcement poller does not display total counts. Skipping
    // this second Prisma operation avoids creating another request-scoped
    // database client for every summary poll on Cloudflare Workers.
    const total = includeTotal ? await prisma.session.count({ where }) : null;

    const formattedSessions = sessions.map((session: any) => ({
      id: session.id,
      name: session.name,
      date: session.date,
      startedAt: session.startedAt,
      ended: session.ended,
      cancelled: session.cancelled,
      cancellationReason: session.cancellationReason,
      type: {
        id: session.sessionType.id,
        name: session.sessionType.name,
        description: session.sessionType.description,
        category: session.type,
        gameId: session.sessionType.gameId ? Number(session.sessionType.gameId) : null,
        slots: session.sessionType.slots,
      },
      host: session.owner
        ? {
            userId: Number(session.owner.userid),
            username: session.owner.username,
            thumbnail: session.owner.picture,
          }
        : null,
      participantsCount: summaryOnly ? session._count.users : session.users.length,
      participants: summaryOnly
        ? []
        : session.users.map((participant: any) => ({
            userId: Number(participant.user.userid),
            username: participant.user.username,
            thumbnail: participant.user.picture,
            slot: participant.slot,
            role: participant.roleID,
          })),
      status: session.ended
        ? 'ended'
        : session.startedAt
          ? 'in-progress'
          : session.date < now
            ? 'missed'
            : 'scheduled',
      notes: summaryOnly
        ? []
        : session.notes.map((note: any) => ({
            id: note.id,
            authorId: note.authorId,
            content: note.content,
            createdAt: note.createdAt,
            updatedAt: note.updatedAt,
          })),
    }));

    const sessionsByDate = formattedSessions.reduce<Record<string, typeof formattedSessions>>(
      (acc, session) => {
        const key = session.date.toISOString().slice(0, 10);
        (acc[key] ??= []).push(session);
        return acc;
      },
      {},
    );

    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).json({
      success: true,
      sessions: formattedSessions,
      sessionsByDate,
      dateRange: {
        startDate: start.toISOString(),
        endDate: end.toISOString(),
        hoursAhead: !startDate && !endDate ? hoursAhead : undefined,
      },
      pagination: {
        total,
        page,
        pageSize: take,
        totalPages: total === null ? null : Math.ceil(total / take),
        hasMore: total === null ? sessions.length === take : page * take < total,
      },
    });
  } catch (error: any) {
    console.error('[Public Sessions API] Failed to fetch upcoming sessions', {
      workspaceId,
      page,
      take,
      summaryOnly,
      code: error?.code ?? null,
      message: error?.message ?? String(error),
    });
    return res.status(503).json({
      success: false,
      error: 'Upcoming sessions are temporarily unavailable.',
    });
  }
}
