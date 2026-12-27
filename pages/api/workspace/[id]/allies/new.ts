import { AuthenticatedRequest } from '@/lib/withAuth';
import prisma from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiResponse } from 'next';
import * as noblox from 'noblox.js';

type Data = {
  success: boolean;
  error?: string;
};

export default withPermissionCheck(handler, 'create_alliances');

export async function handler(req: AuthenticatedRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  if (!req.auth.userId) return res.status(401).json({ success: false, error: 'Not logged in' });

  const workspaceId =
    typeof req.query.id === 'string' && /^\d+$/.test(req.query.id) ? Number(req.query.id) : NaN;
  const groupId = Number(req.body?.groupId);
  const reps = req.body?.reps;

  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid workspace ID' });
  }
  if (!Number.isSafeInteger(groupId) || groupId <= 0) {
    return res.status(400).json({ success: false, error: 'Enter a valid Roblox group ID' });
  }
  if (!Array.isArray(reps) || reps.length === 0) {
    return res.status(400).json({ success: false, error: 'Select at least one representative' });
  }

  const representativeIds = reps.map((value: unknown) => String(value));
  if (
    representativeIds.some(
      (value: string) =>
        !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0,
    )
  ) {
    return res
      .status(400)
      .json({ success: false, error: 'One or more representatives are invalid' });
  }

  try {
    const groupInfo = await noblox.getGroup(groupId);
    if (!groupInfo) return res.status(400).json({ success: false, error: 'Invalid group ID' });

    const groupIcon = await noblox.getLogo(groupId, '420x420');
    await prisma.ally.create({
      data: {
        notes: [typeof req.body?.notes === 'string' ? req.body.notes.trim() : 'This note is empty'],
        workspaceGroupId: workspaceId,
        groupId: String(groupId),
        name: groupInfo.name,
        icon: groupIcon,
        reps: {
          connect: representativeIds.map((userId: string) => ({ userid: BigInt(userId) })),
        },
      },
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('[Alliances] Failed to create alliance', { workspaceId, groupId, error });
    return res.status(500).json({ success: false, error: 'Unable to create alliance' });
  }
}
