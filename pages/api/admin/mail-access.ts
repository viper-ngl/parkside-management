import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import { validateCsrf } from '@/utils/csrf';
import prisma from '@/utils/database';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';
import type { NextApiResponse } from 'next';

export default withAuth(async (req: AuthenticatedRequest, res: NextApiResponse) => {
  const owner = await prisma.user.findUnique({
    where: { userid: req.auth.userId },
    select: { isOwner: true },
  });
  if (!owner?.isOwner)
    return res.status(403).json({ success: false, error: 'Owner access required.' });

  try {
    if (req.method === 'GET') {
      const result = await mailboxBackendRequest<{
        grants?: Array<{ discordId: string; email: string; suspended: boolean }>;
      }>(req, '/admin/access', 'GET');
      return res.json({ success: true, grants: result.grants ?? [] });
    }
    if (req.method === 'POST' || req.method === 'DELETE') {
      if (!validateCsrf(req, res))
        return res.status(403).json({ success: false, error: 'Invalid origin' });
      const discordId = String(req.body?.discordId ?? '').trim();
      const email = String(req.body?.email ?? '')
        .trim()
        .toLowerCase();
      if (!/^\d{17,20}$/.test(discordId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res
          .status(400)
          .json({ success: false, error: 'Enter a valid Discord ID and email address.' });
      }
      const result = await mailboxBackendRequest<{
        success: boolean;
        discordId: string;
        email: string;
      }>(req, '/admin/access', req.method, { discordId, email });
      return res.json({ success: true, access: result });
    }
    res.setHeader('Allow', 'GET, POST, DELETE');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (error: any) {
    console.error('[Mail access administration] Backend request failed:', {
      method: req.method,
      status: error?.status,
      message: error?.message,
    });
    return res.status(mailboxErrorStatus(error)).json({
      success: false,
      error: error?.message || 'Mail access is temporarily unavailable.',
    });
  }
});
