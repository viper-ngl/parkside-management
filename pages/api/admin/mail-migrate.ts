import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import { validateCsrf } from '@/utils/csrf';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';
import { syncGroupMembers } from '@/utils/permissionsManager';
import type { NextApiResponse } from 'next';

export default withAuth(async (req: AuthenticatedRequest, res: NextApiResponse) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed.' });
  }
  if (!validateCsrf(req, res)) {
    return res.status(403).json({ success: false, error: 'Invalid origin' });
  }

  try {
    const systemSync = await syncGroupMembers(993201720);
    const result = await mailboxBackendRequest<{
      success: boolean;
      scanned: number;
      linked: number;
      unmatched: number;
      refreshed: number;
      updatedAssignments: number;
      updatedShared: number;
      profileErrors?: Array<{ roblox_id: string; error: string }>;
    }>(req, '/admin/migrate-identities', 'POST', { forceRefresh: true });
    return res.status(200).json({ success: true, systemSync, ...result });
  } catch (error) {
    return res.status(mailboxErrorStatus(error)).json({
      success: false,
      error: error instanceof Error ? error.message : 'Mailbox identity migration failed.',
    });
  }
});
