import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import cache from '@/utils/cache';
import prisma from '@/utils/database';
import type { NextApiRequest, NextApiResponse } from 'next';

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

  const rawWorkspaceId = req.query.id;
  const workspaceGroupId =
    typeof rawWorkspaceId === 'string' && /^[1-9]\d*$/.test(rawWorkspaceId)
      ? Number(rawWorkspaceId)
      : NaN;
  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });
  }

  const userId = req.auth.userId;
  if (typeof userId !== 'bigint' || userId <= 0n) {
    return res.status(401).json({ success: false, error: 'Not logged in' });
  }

  const cached = await cache.get<Data>(`member:${workspaceGroupId}:${userId.toString()}`);
  if (cached) return res.status(200).json(cached);

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceGroupId_userId: {
        workspaceGroupId,
        userId,
      },
    },
  });

  if (!member) return res.status(404).json({ success: false, error: 'Member not found' });

  await cache.set(
    `member:${workspaceGroupId}:${userId.toString()}`,
    {
      success: true,
      member: {
        userId: Number(member.userId),
        isAdmin: member.isAdmin,
        joinDate: member.joinDate,
        timezone: member.timezone,
      },
    },
    300,
  );
  return res.status(200).json({
    success: true,
    member: {
      userId: Number(member.userId),
      isAdmin: member.isAdmin,
      joinDate: member.joinDate,
      timezone: member.timezone,
    },
  });
});
