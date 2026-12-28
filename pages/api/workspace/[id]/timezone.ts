import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import prisma from '@/utils/database';
import { NextApiResponse } from 'next';

export default withAuth(handler);

async function handler(req: AuthenticatedRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const userId = req.auth.userId;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { id } = req.query;
  const { timezone } = req.body;

  if (!timezone || typeof timezone !== 'string') {
    return res.status(400).json({ error: 'Invalid timezone' });
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    return res.status(400).json({ error: 'Invalid timezone' });
  }

  try {
    const existingMember = await prisma.workspaceMember.findUnique({
      where: {
        workspaceGroupId_userId: {
          workspaceGroupId: parseInt(id as string),
          userId: BigInt(userId),
        },
      },
      select: {
        timezone: true,
      },
    });
    if (!existingMember) {
      return res.status(200).json({ success: true, updated: false, reason: 'Member not found' });
    }
    if (existingMember.timezone !== timezone) {
      await prisma.workspaceMember.update({
        where: {
          workspaceGroupId_userId: {
            workspaceGroupId: parseInt(id as string),
            userId: BigInt(userId),
          },
        },
        data: {
          timezone: timezone,
        },
      });

      return res.status(200).json({ success: true, updated: true });
    }

    return res.status(200).json({ success: true, updated: false });
  } catch (error) {
    const prismaError = error as { code?: string; message?: string; meta?: unknown };
    console.error('[Workspace Timezone] Database operation failed:', {
      workspaceGroupId: Number(id),
      code: prismaError?.code ?? null,
      message: prismaError?.message ?? String(error),
      meta: prismaError?.meta ?? null,
    });
    if (prismaError?.code === 'P2021' || prismaError?.code === 'P2022') {
      return res.status(503).json({
        success: false,
        error: 'The workspace database schema is out of date. Apply pending database migrations.',
        code: prismaError.code,
      });
    }
    return res.status(500).json({ error: 'Internal server error' });
  }
}
