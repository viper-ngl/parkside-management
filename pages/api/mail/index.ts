import { withAuth } from '@/lib/withAuth';
import type { AuthenticatedRequest } from '@/lib/withAuth';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';

export default withAuth(async (req: AuthenticatedRequest, res) => {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  const requested =
    (Array.isArray(req.query.folder) ? req.query.folder[0] : req.query.folder) === 'sent';
  const rawEmail = Array.isArray(req.query.email) ? req.query.email[0] : req.query.email;
  const emailQuery =
    typeof rawEmail === 'string' && rawEmail ? `&email=${encodeURIComponent(rawEmail)}` : '';
  try {
    let folder = 'INBOX';
    if (requested) {
      const result = await mailboxBackendRequest<{
        folders?: Array<{ id?: string; name?: string; specialUse?: string | null }>;
      }>(req, `/folders?${emailQuery.replace(/^&/, '')}`, 'GET');
      const sent = (result.folders ?? []).find(
        (item) =>
          item.specialUse?.toLowerCase() === '\\sent' ||
          /sent/i.test(`${item.name || ''} ${item.id || ''}`),
      );
      if (!sent?.id) return res.json({ success: true, messages: [], nextCursor: null });
      folder = sent.id;
    }
    const result = await mailboxBackendRequest<{ messages?: Array<any> }>(
      req,
      `/messages?folder=${encodeURIComponent(folder)}${emailQuery}`,
      'GET',
    );
    const messages = (result.messages ?? []).map((item) => ({
      id: `${folder}~${item.uid}`,
      direction: requested ? 'outbound' : 'inbound',
      from: String(item.from ?? item.fromName ?? 'Unknown sender'),
      to: Array.isArray(item.to)
        ? item.to
            .map((address: any) => (typeof address === 'string' ? address : address?.address))
            .filter(Boolean)
        : [],
      subject: String(item.subject || '(No subject)'),
      preview: String(item.preview || ''),
      read: !item.unread,
      hasAttachments: Boolean(item.hasAttachments),
      createdAt: item.date ? new Date(item.date).toISOString() : new Date().toISOString(),
      avatarUrl: null,
      peerName: item.fromName || null,
    }));
    return res.json({ success: true, messages, nextCursor: null });
  } catch (error: any) {
    console.error('[MAIL] Backend list failed:', {
      sent: requested,
      status: error?.status,
      message: error?.message,
    });
    return res
      .status(mailboxErrorStatus(error))
      .json({ success: false, error: error?.message || 'Unable to load messages.' });
  }
});
