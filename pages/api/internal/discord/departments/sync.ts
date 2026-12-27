import { safeEqual } from '@/lib/security';
import { syncDiscordDepartmentMembers } from '@/utils/discordDepartmentSync';
import type { NextApiRequest, NextApiResponse } from 'next';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const expected = process.env.BOT_SECRET || '';
  const supplied = req.headers['x-bot-secret'];
  if (!expected || typeof supplied !== 'string' || !safeEqual(supplied, expected)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  const workspaceGroupId = Number(req.body?.workspaceGroupId);
  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid workspace ID' });
  }

  try {
    const result = await syncDiscordDepartmentMembers(workspaceGroupId);
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('[Internal Discord Department Sync] Failed', {
      workspaceGroupId,
      error,
    });
    return res.status(502).json({
      success: false,
      error: error instanceof Error ? error.message : 'Department synchronization failed.',
    });
  }
}
