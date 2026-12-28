import { withAuth } from '@/lib/withAuth';
import type { AuthenticatedRequest } from '@/lib/withAuth';
import prisma from '@/utils/database';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';

export default withAuth(async (req: AuthenticatedRequest, res) => {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  try {
    // The owner mailbox directory is available without linking a Discord
    // account. Do not turn its unrelated personal-mail summary into a 409.
    const identity = await prisma.user.findUnique({
      where: { userid: req.auth.userId },
      select: { isOwner: true, discordUser: { select: { discordUserId: true } } },
    });
    if (identity?.isOwner && !identity.discordUser?.discordUserId) {
      return res.json({
        success: true,
        enabled: false,
        suspended: false,
        address: null,
        mailboxes: [],
        unread: 0,
      });
    }

    const account = await mailboxBackendRequest<{
      assigned?: boolean;
      email?: string | null;
      suspended?: boolean;
      mailboxes?: string[];
    }>(req, '/me', 'GET');
    if (account.suspended)
      return res.json({
        success: true,
        enabled: false,
        suspended: true,
        address: account.email ?? null,
        mailboxes: account.mailboxes ?? [],
        unread: 0,
      });
    if (!account.assigned || !account.email)
      return res.json({
        success: true,
        enabled: false,
        suspended: false,
        address: null,
        mailboxes: account.mailboxes ?? [],
        unread: 0,
      });
    const inbox = await mailboxBackendRequest<{ messages?: Array<{ unread?: boolean }> }>(
      req,
      '/messages?folder=INBOX',
      'GET',
    );
    return res.json({
      success: true,
      enabled: true,
      suspended: false,
      address: account.email,
      mailboxes: account.mailboxes ?? [account.email],
      unread: (inbox.messages ?? []).filter((message) => message.unread).length,
    });
  } catch (error: any) {
    console.error('[MAIL] Backend summary failed:', {
      status: error?.status,
      message: error?.message,
    });
    return res.status(mailboxErrorStatus(error)).json({
      success: false,
      error: error?.message || 'Parkside Mail is temporarily unavailable.',
    });
  }
});
