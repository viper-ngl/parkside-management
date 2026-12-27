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
      typeof rawWorkspaceId === 'string' && /^\d+$/.test(rawWorkspaceId)
        ? Number(rawWorkspaceId)
        : NaN;

    if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid workspace id' });
    }

    try {
      const [statusCounts, reviewed] = await Promise.all([
        prisma.applicationSubmission.groupBy({
          by: ['status'],
          where: { workspaceGroupId },
          _count: { _all: true },
        }),
        prisma.applicationSubmission.findMany({
          where: { workspaceGroupId, reviewedAt: { not: null } },
          select: { createdAt: true, reviewedAt: true },
          take: 500,
          orderBy: { reviewedAt: 'desc' },
        }),
      ]);

      const counts = new Map(statusCounts.map((item) => [item.status, item._count._all]));
      const total = statusCounts.reduce((sum, item) => sum + item._count._all, 0);
      const avgReviewHours = reviewed.length
        ? Math.round(
            (reviewed.reduce(
              (acc, item) =>
                acc +
                (item.reviewedAt!.getTime() - item.createdAt.getTime()) / 3600000,
              0,
            ) /
              reviewed.length) *
              10,
          ) / 10
        : null;

      return res.status(200).json({
        success: true,
        pending: counts.get('pending') ?? 0,
        accepted: counts.get('accepted') ?? 0,
        denied: counts.get('denied') ?? 0,
        total,
        avgReviewHours,
      });
    } catch (error) {
      const prismaCode =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      console.error('[Applications] Failed to load application counts', {
        workspaceGroupId,
        prismaCode: prismaCode || null,
        error,
      });

      if (prismaCode === 'P2021' || prismaCode === 'P2022') {
        return res.status(503).json({
          success: false,
          error:
            'The applications database schema is not up to date. Run the pending Prisma migrations and try again.',
          code: prismaCode,
        });
      }

      return res.status(500).json({
        success: false,
        error: 'Unable to load application statistics',
      });
    }
  },
  ['applications.view', 'applications.review', 'applications.manage'],
);
