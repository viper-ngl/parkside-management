import { syncDiscordDepartmentMembers } from '@/utils/discordDepartmentSync';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

const syncingWorkspaces = new Set<number>();

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const rawId = req.query.id;
  const workspaceGroupId =
    typeof rawId === 'string' && /^\d+$/.test(rawId) ? Number(rawId) : NaN;
  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid workspace ID' });
  }

  if (syncingWorkspaces.has(workspaceGroupId)) {
    return res.status(409).json({ success: false, error: 'A department sync is already running.' });
  }

  syncingWorkspaces.add(workspaceGroupId);
  try {
    const result = await syncDiscordDepartmentMembers(workspaceGroupId);
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('[Discord Department Sync] Failed', {
      workspaceGroupId,
      error,
    });
    return res.status(502).json({
      success: false,
      error: error instanceof Error ? error.message : 'Discord department synchronization failed.',
    });
  } finally {
    syncingWorkspaces.delete(workspaceGroupId);
  }
}

export default withPermissionCheck(handler, 'admin');
