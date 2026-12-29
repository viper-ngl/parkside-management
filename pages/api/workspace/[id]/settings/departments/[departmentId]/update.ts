import prisma from '@/utils/database';
import { syncLineManagersFromDepartmentLeads } from '@/utils/departmentLeads';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

type PrismaFailure = {
  code?: string;
  message?: string;
  meta?: unknown;
};

const handler = async (req: NextApiRequest, res: NextApiResponse) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const workspaceGroupId = Number(req.query.id);
  const departmentId = req.query.departmentId;
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  if (
    !Number.isSafeInteger(workspaceGroupId) ||
    workspaceGroupId <= 0 ||
    typeof departmentId !== 'string' ||
    !departmentId
  ) {
    return res.status(400).json({ error: 'Invalid workspace or department ID' });
  }

  const data: {
    name?: string;
    color?: string | null;
    leadUserId?: bigint | null;
  } = {};

  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return res.status(400).json({ error: 'Department name is required' });
    }
    if (body.name.trim().length > 80) {
      return res.status(400).json({ error: 'Department name must be 80 characters or fewer' });
    }
    data.name = body.name.trim();
  }

  if (body.color !== undefined) {
    if (
      body.color !== null &&
      (typeof body.color !== 'string' || !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(body.color))
    ) {
      return res.status(400).json({ error: 'Department color must be a valid hex color' });
    }
    data.color = body.color;
  }

  let nextLeadId: bigint | null | undefined;
  if (body.leadUserId === null || body.leadUserId === '') {
    nextLeadId = null;
    data.leadUserId = null;
  } else if (body.leadUserId !== undefined) {
    try {
      if (
        (typeof body.leadUserId !== 'string' &&
          typeof body.leadUserId !== 'number' &&
          typeof body.leadUserId !== 'bigint') ||
        !/^\d+$/.test(String(body.leadUserId))
      ) {
        throw new Error('Invalid user ID');
      }
      nextLeadId = BigInt(body.leadUserId);
    } catch {
      return res.status(400).json({ error: 'Invalid department lead user ID' });
    }

    if (nextLeadId <= 0n) {
      return res.status(400).json({ error: 'Invalid department lead user ID' });
    }

    data.leadUserId = nextLeadId;
  }

  if (Object.keys(data).length === 0) {
    return res.status(400).json({ error: 'No department changes were provided' });
  }

  try {
    // Resolve the department inside the workspace before updating by its globally
    // unique UUID. This avoids relying on a compound unique selector for updates.
    const existing = await prisma.department.findFirst({
      where: { id: departmentId, workspaceGroupId },
      select: { id: true, leadUserId: true },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Department not found in this workspace' });
    }

    if (nextLeadId != null) {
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
        return res.status(400).json({ error: 'Department lead must be a workspace member' });
      }
    }

    const updated = await prisma.department.update({
      where: { id: existing.id },
      data,
      select: {
        id: true,
        name: true,
        color: true,
        leadUserId: true,
        workspaceGroupId: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    let leadUser = null;
    if (updated.leadUserId != null) {
      leadUser = await prisma.user.findUnique({
        where: { userid: updated.leadUserId },
        select: { userid: true, username: true, picture: true },
      });
    }

    let warning: string | undefined;
    if (nextLeadId != null && nextLeadId !== existing.leadUserId) {
      try {
        await syncLineManagersFromDepartmentLeads(workspaceGroupId, {
          departmentIds: [departmentId],
        });
      } catch (syncError) {
        console.error('[Department Update] Line-manager sync failed:', {
          workspaceGroupId,
          departmentId,
          error: syncError,
        });
        warning =
          'Department saved, but line-manager assignments could not be refreshed. Retry the sync later.';
      }
    }

    return res.status(200).json({
      ...(warning ? { warning } : {}),
      department: {
        ...updated,
        leadUserId: updated.leadUserId == null ? null : Number(updated.leadUserId),
        leadUser: leadUser
          ? {
              userid: Number(leadUser.userid),
              username: leadUser.username,
              picture: leadUser.picture,
            }
          : null,
      },
    });
  } catch (error) {
    const failure = error as PrismaFailure;
    console.error('[Department Update] Failed to save department:', {
      workspaceGroupId,
      departmentId,
      code: failure?.code ?? null,
      message: failure?.message ?? String(error),
      meta: failure?.meta ?? null,
    });

    if (failure?.code === 'P2025') {
      return res.status(404).json({ error: 'Department or selected lead was not found' });
    }

    if (failure?.code === 'P2021' || failure?.code === 'P2022') {
      return res.status(503).json({
        error: 'The department database schema is out of date. Apply pending database migrations.',
        code: failure.code,
      });
    }

    if (failure?.code === 'P2003') {
      return res.status(400).json({ error: 'The selected department lead is not valid' });
    }

    if (failure?.code === 'P2002') {
      return res.status(409).json({ error: 'A department with these details already exists' });
    }

    return res.status(500).json({
      error: 'Failed to update department. Check the Worker logs for the associated error.',
    });
  }
};

export default withPermissionCheck(handler, 'admin');
