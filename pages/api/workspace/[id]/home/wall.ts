import cache from '@/utils/cache';
import prisma, { wallPost } from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

type Data = { success: boolean; error?: string; posts?: wallPost[] };

export default withPermissionCheck(handler, 'view_wall');

export async function handler(req: NextApiRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });

  const workspaceGroupId = Number(Array.isArray(req.query.id) ? req.query.id[0] : req.query.id);
  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0)
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });

  try {
    const data = await cache.swr<Data>(
      `workspace:${workspaceGroupId}:home:wall`,
      async () => {
        const posts = await prisma.wallPost.findMany({
          where: { workspaceGroupId },
          include: { author: { select: { username: true, picture: true } } },
          orderBy: { createdAt: 'desc' },
          take: 30,
        });

        return JSON.parse(
          JSON.stringify({ success: true, posts }, (_key, value) =>
            typeof value === 'bigint' ? value.toString() : value,
          ),
        ) as Data;
      },
      { freshFor: 10, staleFor: 60 },
    );

    return res.status(200).json(data);
  } catch (error) {
    const prismaError = error as { code?: string; message?: string; meta?: unknown };
    console.error('[Workspace Wall] Database query failed:', {
      workspaceGroupId,
      code: prismaError?.code ?? null,
      message: prismaError?.message ?? String(error),
      meta: prismaError?.meta ?? null,
    });
    if (prismaError?.code === 'P2021' || prismaError?.code === 'P2022') {
      return res.status(503).json({
        success: false,
        error: 'The workspace database schema is out of date. Apply pending database migrations.',
      });
    }
    return res.status(500).json({ success: false, error: 'Unable to load the workspace wall.' });
  }
}
