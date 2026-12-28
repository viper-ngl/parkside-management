import { withAuth } from '@/lib/withAuth';
import type { AuthenticatedRequest } from '@/lib/withAuth';
import { validateCsrf } from '@/utils/csrf';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';

function parseId(value: unknown): { folder: string; uid: number } | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return null;
  const match = raw.match(/^(.+)~(\d+)$/);
  if (!match) return null;
  const uid = Number(match[2]);
  const folder = match[1];
  if (!folder || folder.length > 255 || /[\u0000-\u001f\u007f]/.test(folder)) return null;
  return Number.isSafeInteger(uid) && uid > 0 ? { folder, uid } : null;
}

export default withAuth(async (req: AuthenticatedRequest, res) => {
  const parsed = parseId(req.query.id);
  if (!parsed) return res.status(400).json({ success: false, error: 'Invalid message ID' });
  if (req.method !== 'GET' && !validateCsrf(req, res))
    return res.status(403).json({ success: false, error: 'Invalid origin' });
  try {
    if (req.method === 'GET') {
      const result = await mailboxBackendRequest<{ message?: any }>(
        req,
        `/message?uid=${parsed.uid}&folder=${encodeURIComponent(parsed.folder)}${req.query.email ? `&email=${encodeURIComponent(String(req.query.email))}` : ''}`,
        'GET',
      );
      const item = result.message ?? {};
      const from = String(item.from ?? '');
      const to = String(item.to ?? '');
      return res.json({
        success: true,
        message: {
          id: `${parsed.folder}~${parsed.uid}`,
          direction: parsed.folder === 'Sent' ? 'outbound' : 'inbound',
          from,
          to: to ? to.split(',').map((value) => value.trim()) : [],
          subject: String(item.subject || '(No subject)'),
          preview: String(item.text || '').slice(0, 180),
          read: true,
          hasAttachments: false,
          createdAt: item.date ? new Date(item.date).toISOString() : new Date().toISOString(),
          avatarUrl: null,
          peerName: null,
          cc: [],
          text: item.text ?? '',
          html: null,
          attachments: [],
        },
      });
    }
    if (req.method === 'PATCH') {
      if (typeof req.body?.read !== 'boolean')
        return res.status(400).json({ success: false, error: 'Provide a read value' });
      await mailboxBackendRequest(req, '/actions', 'POST', {
        action: req.body.read ? 'read' : 'unread',
        uid: parsed.uid,
        folder: parsed.folder,
        email: req.body?.email,
      });
      return res.json({ success: true });
    }
    if (req.method === 'DELETE') {
      await mailboxBackendRequest(req, '/actions', 'POST', {
        action: 'delete',
        uid: parsed.uid,
        folder: parsed.folder,
        email: req.body?.email,
      });
      return res.json({ success: true });
    }
    res.setHeader('Allow', 'GET, PATCH, DELETE');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (error: any) {
    console.error('[MAIL] Backend message operation failed:', {
      method: req.method,
      status: error?.status,
      message: error?.message,
    });
    return res
      .status(mailboxErrorStatus(error))
      .json({ success: false, error: error?.message || 'The message could not be loaded.' });
  }
});
