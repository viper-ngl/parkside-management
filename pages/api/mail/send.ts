import { withAuth } from '@/lib/withAuth';
import type { AuthenticatedRequest } from '@/lib/withAuth';
import { validateCsrf } from '@/utils/csrf';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';
import { checkRateLimit, sendRateLimitExceeded } from '@/utils/rateLimit';

export default withAuth(async (req: AuthenticatedRequest, res) => {
  if (req.method !== 'POST')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  if (!validateCsrf(req, res))
    return res.status(403).json({ success: false, error: 'Invalid origin' });
  if (!(await checkRateLimit(req, 'mail-send', 20, 10 * 60_000))) return sendRateLimitExceeded(res);
  const to = Array.isArray(req.body?.to) ? req.body.to : [];
  const cc = Array.isArray(req.body?.cc) ? req.body.cc : [];
  const recipients = [
    ...new Set([...to, ...cc].map((value) => String(value).trim()).filter(Boolean)),
  ];
  const subject =
    typeof req.body?.subject === 'string' ? req.body.subject.trim().slice(0, 200) : '';
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!recipients.length || recipients.length > 10 || !subject || !body || body.length > 50000) {
    return res.status(400).json({
      success: false,
      error: 'Enter valid recipients, a subject, and a message under 50,000 characters.',
    });
  }
  try {
    const result = await mailboxBackendRequest<any>(req, '/send', 'POST', {
      to: recipients.join(','),
      groupIds: [],
      subject,
      text: body,
      email: req.body?.email,
    });
    return res.json({
      success: true,
      message: {
        id: String(result.messageId || Date.now()),
        direction: 'outbound',
        from: '',
        to: recipients,
        subject,
        preview: body.slice(0, 180),
        read: true,
        hasAttachments: false,
        createdAt: new Date().toISOString(),
        avatarUrl: null,
        peerName: null,
        cc,
        text: body,
        html: null,
        attachments: [],
      },
    });
  } catch (error: any) {
    console.error('[MAIL] Backend send failed:', {
      status: error?.status,
      message: error?.message,
    });
    return res
      .status(mailboxErrorStatus(error))
      .json({ success: false, error: error?.message || 'The message could not be sent.' });
  }
});
