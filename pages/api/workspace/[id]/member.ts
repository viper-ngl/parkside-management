import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import cache from '@/utils/cache';
import prisma from '@/utils/database';
import type { NextApiResponse } from 'next';

type Data = {
  success: boolean;
  error?: string;
  member?: {
    userId: number;
    isAdmin: boolean | null;
    joinDate: Date | null;
    timezone: string | null;
  };
};

export default withAuth(async function handler(
  req: AuthenticatedRequest,
  res: NextApiResponse<Data>,
) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  const raw = req.query.id;
  const workspaceGroupId = typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0)
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });
  const userId = req.auth.userId;
  if (typeof userId !== 'bigint' || userId <= 0n)
    return res.status(401).json({ success: false, error: 'Not logged in' });

  try {
    const key = `member:${workspaceGroupId}:${userId.toString()}`;
    const cached = await cache.get<Data>(key).catch(() => null);
    if (cached) return res.status(200).json(cached);
    const member = await prisma.workspaceMember.findUnique({
      where: { workspaceGroupId_userId: { workspaceGroupId, userId } },
      select: { userId: true, isAdmin: true, joinDate: true, timezone: true },
    });
    if (!member) return res.status(404).json({ success: false, error: 'Member not found' });
    const result: Data = {
      success: true,
      member: {
        userId: Number(member.userId),
        isAdmin: member.isAdmin,
        joinDate: member.joinDate,
        timezone: member.timezone,
      },
    };
    await cache
      .set(key, result, 300)
      .catch((error) => console.warn('[Member] Cache write failed:', error));
    return res.status(200).json(result);
  } catch (error: any) {
    console.error('[Member] Failed to load workspace membership', {
      workspaceGroupId,
      userId: userId.toString(),
      code: error?.code ?? null,
      message: error?.message ?? String(error),
    });
    return res
      .status(503)
      .json({ success: false, error: 'Workspace membership is temporarily unavailable.' });
  }
});
