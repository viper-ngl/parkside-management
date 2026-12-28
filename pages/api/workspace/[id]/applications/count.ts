import prisma from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

export default withPermissionCheck(
  async (req: NextApiRequest, res: NextApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }
    const raw = req.query.id;
    const workspaceGroupId = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid workspace id' });
    }

    try {
      const [pending, accepted, denied, total, reviewed] = await Promise.all([
        prisma.applicationSubmission.count({ where: { workspaceGroupId, status: 'pending' } }),
        prisma.applicationSubmission.count({ where: { workspaceGroupId, status: 'accepted' } }),
        prisma.applicationSubmission.count({ where: { workspaceGroupId, status: 'denied' } }),
        prisma.applicationSubmission.count({ where: { workspaceGroupId } }),
        prisma.applicationSubmission.findMany({
          where: { workspaceGroupId, reviewedAt: { not: null } },
          select: { createdAt: true, reviewedAt: true },
          take: 500,
          orderBy: { reviewedAt: 'desc' },
        }),
      ]);
      const avgReviewHours = reviewed.length
        ? Math.round(
            (reviewed.reduce(
              (sum, item) =>
                sum +
                Math.max(0, (item.reviewedAt!.getTime() - item.createdAt.getTime()) / 3600000),
              0,
            ) /
              reviewed.length) *
              10,
          ) / 10
        : null;
      return res
        .status(200)
        .json({ success: true, pending, accepted, denied, total, avgReviewHours });
    } catch (error: any) {
      console.error('[Applications] Failed to load application counts', {
        workspaceGroupId,
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      });
      if (error?.code === 'P2021' || error?.code === 'P2022') {
        return res
          .status(503)
          .json({
            success: false,
            error: 'The applications database schema is not up to date.',
            code: error.code,
          });
      }
      return res
        .status(503)
        .json({ success: false, error: 'Application statistics are temporarily unavailable.' });
    }
  },
  ['applications.view', 'applications.review', 'applications.manage'],
);
