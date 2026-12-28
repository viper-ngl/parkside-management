import prisma, { wallPost } from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';
type Data = {
  success: boolean;
  error?: string;
  posts?: wallPost[];
};

export default withPermissionCheck(handler, 'view_wall');

export async function handler(req: NextApiRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  let sessions: any[];
  try {
    sessions = await prisma.wallPost.findMany({
      where: {
        workspaceGroupId: parseInt(req.query.id as string),
      },
      include: {
        author: {
          select: {
            username: true,
            picture: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  } catch (error) {
    const prismaError = error as { code?: string; message?: string; meta?: unknown };
    console.error('[Workspace Wall] Database query failed:', {
      workspaceGroupId: Number(req.query.id),
      code: prismaError?.code ?? null,
      message: prismaError?.message ?? String(error),
      meta: prismaError?.meta ?? null,
    });
    if (prismaError?.code === 'P2021' || prismaError?.code === 'P2022') {
      return res
        .status(503)
        .json({
          success: false,
          error: 'The workspace database schema is out of date. Apply pending database migrations.',
        });
    }
    return res.status(500).json({ success: false, error: 'Unable to load the workspace wall.' });
  }

  res.status(200).json({
    success: true,
    posts: JSON.parse(
      JSON.stringify(sessions, (key, value) =>
        typeof value === 'bigint' ? value.toString() : value,
      ),
    ),
  });
}
