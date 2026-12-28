import prisma from '@/utils/database';
import { syncLineManagersFromDepartmentLeads } from '@/utils/departmentLeads';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

const handler = async (req: NextApiRequest, res: NextApiResponse) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { id, departmentId } = req.query;
  const workspaceGroupId = Number(id);
  const { name, color, leadUserId } = req.body ?? {};

  if (
    !Number.isSafeInteger(workspaceGroupId) ||
    workspaceGroupId <= 0 ||
    typeof departmentId !== 'string'
  ) {
    return res.status(400).json({ error: 'Invalid workspace or department ID' });
  }

  try {
    let nextLeadId: bigint | null | undefined;
    if (leadUserId === null || leadUserId === '') {
      nextLeadId = null;
    } else if (leadUserId !== undefined) {
      try {
        nextLeadId = BigInt(leadUserId);
      } catch {
        return res.status(400).json({ error: 'Invalid lead user ID' });
      }

      if (nextLeadId <= 0n) {
        return res.status(400).json({ error: 'Invalid lead user ID' });
      }

      const member = await prisma.workspaceMember.findUnique({
        where: {
          workspaceGroupId_userId: {
            workspaceGroupId,
            userId: nextLeadId,
          },
        },
        select: { userId: true },
      });
      if (!member) {
        return res.status(400).json({ error: 'Lead must be a workspace member' });
      }
    }

    const department = await prisma.department.update({
      where: {
        id: departmentId,
        workspaceGroupId,
      },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(nextLeadId !== undefined ? { leadUserId: nextLeadId } : {}),
      },
      include: {
        leadUser: {
          select: { userid: true, username: true, picture: true },
        },
      },
    });

    let lineManagerSyncWarning: string | undefined;
    if (nextLeadId != null) {
      try {
        await syncLineManagersFromDepartmentLeads(workspaceGroupId, {
          departmentIds: [departmentId],
        });
      } catch (syncError) {
        console.error('[Department Update] Line-manager synchronization failed:', {
          workspaceGroupId,
          departmentId,
          error: syncError,
        });
        lineManagerSyncWarning =
          'Department saved, but line-manager assignments could not be refreshed. Retry the department lead sync later.';
      }
    }

    return res.status(200).json({
      ...(lineManagerSyncWarning ? { warning: lineManagerSyncWarning } : {}),
      department: {
        ...department,
        leadUserId: department.leadUserId ? Number(department.leadUserId) : null,
        leadUser: department.leadUser
          ? {
              userid: Number(department.leadUser.userid),
              username: department.leadUser.username,
              picture: department.leadUser.picture,
            }
          : null,
      },
    });
  } catch (error) {
    const prismaError = error as { code?: string; message?: string; meta?: unknown };
    console.error('[Department Update] Database operation failed:', {
      workspaceGroupId,
      departmentId,
      code: prismaError?.code ?? null,
      message: prismaError?.message ?? String(error),
      meta: prismaError?.meta ?? null,
    });

    if (prismaError?.code === 'P2025') {
      return res.status(404).json({ error: 'Department or selected lead was not found' });
    }
    if (prismaError?.code === 'P2021' || prismaError?.code === 'P2022') {
      return res.status(503).json({
        error: 'The workspace database schema is out of date. Apply pending database migrations.',
        code: prismaError.code,
      });
    }
    if (prismaError?.code === 'P2003') {
      return res
        .status(400)
        .json({ error: 'The selected department lead is not a valid workspace member' });
    }
    return res.status(500).json({ error: 'Failed to update department' });
  }
};

export default withPermissionCheck(handler, 'admin');
