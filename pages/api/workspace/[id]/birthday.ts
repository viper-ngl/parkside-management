import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import prisma from '@/utils/database';
import type { NextApiResponse } from 'next';

export default withAuth(async function handler(req: AuthenticatedRequest, res: NextApiResponse) {
  const workspaceGroupId = parseInt(req.query.id as string, 10);
  if (!workspaceGroupId)
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });
  const rawUserId = req.auth.userId;
  if (!rawUserId) return res.status(401).json({ success: false, error: 'Not logged in' });
  const userId = BigInt(rawUserId);

  if (req.method === 'GET') {
    try {
      const member = await prisma.workspaceMember.findUnique({
        where: { workspaceGroupId_userId: { workspaceGroupId, userId } },
        select: { birthdayDay: true, birthdayMonth: true },
      });
      return res.json({
        success: true,
        birthdayDay: member?.birthdayDay ?? null,
        birthdayMonth: member?.birthdayMonth ?? null,
      });
    } catch (error) {
      const prismaError = error as { code?: string; message?: string; meta?: unknown };
      console.error('[Workspace Birthday] Read failed:', {
        workspaceGroupId,
        code: prismaError?.code ?? null,
        message: prismaError?.message ?? String(error),
        meta: prismaError?.meta ?? null,
      });
      if (prismaError?.code === 'P2021' || prismaError?.code === 'P2022') {
        return res
          .status(503)
          .json({
            success: false,
            error:
              'The workspace database schema is out of date. Apply pending database migrations.',
          });
      }
      return res.status(500).json({ success: false, error: 'Unable to load birthday details.' });
    }
  }

  if (req.method === 'POST') {
    const { day, month, timezone } = req.body || {};
    if (
      (day !== 0 && (typeof day !== 'number' || day < 1 || day > 31)) ||
      (month !== 0 && (typeof month !== 'number' || month < 1 || month > 12))
    ) {
      return res.status(400).json({ success: false, error: 'Invalid day or month' });
    }
    const existingMember = await prisma.workspaceMember.findUnique({
      where: { workspaceGroupId_userId: { workspaceGroupId, userId } },
      select: { userId: true },
    });
    if (!existingMember) {
      return res.status(403).json({ success: false, error: 'Workspace membership required' });
    }
    try {
      await prisma.workspaceMember.update({
        where: { workspaceGroupId_userId: { workspaceGroupId, userId } },
        data: {
          birthdayDay: day,
          birthdayMonth: month,
          ...(timezone && { timezone }),
        },
      });
      return res.json({ success: true });
    } catch (error) {
      const prismaError = error as { code?: string; message?: string; meta?: unknown };
      console.error('[Workspace Birthday] Update failed:', {
        workspaceGroupId,
        code: prismaError?.code ?? null,
        message: prismaError?.message ?? String(error),
        meta: prismaError?.meta ?? null,
      });
      if (prismaError?.code === 'P2021' || prismaError?.code === 'P2022') {
        return res
          .status(503)
          .json({
            success: false,
            error:
              'The workspace database schema is out of date. Apply pending database migrations.',
          });
      }
      return res.status(500).json({ success: false, error: 'Unable to update birthday details.' });
    }
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
});
