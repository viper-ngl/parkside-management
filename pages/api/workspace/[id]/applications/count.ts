import prisma from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

export default withPermissionCheck(
  async (req: NextApiRequest, res: NextApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const rawWorkspaceId = req.query.id;
    const workspaceGroupId =
      typeof rawWorkspaceId === 'string' && /^\\d+$/.test(rawWorkspaceId)
        ? Number(rawWorkspaceId)
        : NaN;

    if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid workspace id' });
    }

    try {
      const [pending, accepted, denied, total] = await Promise.all([
        prisma.applicationSubmission.count({ where: { workspaceGroupId, status: 'pending' } }),
        prisma.applicationSubmission.count({ where: { workspaceGroupId, status: 'accepted' } }),
        prisma.applicationSubmission.count({ where: { workspaceGroupId, status: 'denied' } }),
        prisma.applicationSubmission.count({ where: { workspaceGroupId } }),
      ]);

      const reviewed = await prisma.applicationSubmission.findMany({
        where: { workspaceGroupId, reviewedAt: { not: null } },
        select: { createdAt: true, reviewedAt: true },
        take: 500,
        orderBy: { reviewedAt: 'desc' },
      });

      const avgReviewHours = reviewed.length
        ? Math.round(
            (reviewed.reduce(
              (acc, item) =>
                acc +
                (new Date(item.reviewedAt!).getTime() - new Date(item.createdAt).getTime()) /
                  3600000,
              0,
            ) /
              reviewed.length) *
              10,
          ) / 10
        : null;

      return res.status(200).json({
        success: true,
        pending,
        accepted,
        denied,
        total,
        avgReviewHours,
      });
    } catch (error) {
      console.error('[Applications] Failed to load application counts', {
        workspaceGroupId,
        error,
      });
      return res.status(500).json({
        success: false,
        error: 'Unable to load application statistics',
      });
    }
  },
  ['applications.view', 'applications.review', 'applications.manage'],
);
