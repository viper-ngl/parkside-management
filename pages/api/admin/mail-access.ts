import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import { validateCsrf } from '@/utils/csrf';
import prisma from '@/utils/database';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';
import type { NextApiResponse } from 'next';

function discordAvatarUrl(discordId: string, avatar: string | null | undefined): string {
  if (avatar) {
    const extension = avatar.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.${extension}?size=128`;
  }
  const defaultAvatar = Number((BigInt(discordId) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${defaultAvatar}.png`;
}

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
      const grants = result.grants ?? [];
      const discordIds = [...new Set(grants.map((grant) => String(grant.discordId)))].filter((id) =>
        /^\d{15,25}$/.test(id),
      );
      const profiles = discordIds.length
        ? await prisma.discordUser.findMany({
            where: { discordUserId: { in: discordIds.map((id) => BigInt(id)) } },
            select: { discordUserId: true, username: true, avatar: true },
          })
        : [];
      const byDiscord = new Map(
        profiles.map((profile) => [profile.discordUserId.toString(), profile]),
      );
      return res.json({
        success: true,
        grants: grants.map((grant) => {
          const profile = byDiscord.get(String(grant.discordId));
          return {
            ...grant,
            username: profile?.username || String(grant.discordId),
            avatarUrl: discordAvatarUrl(String(grant.discordId), profile?.avatar),
          };
        }),
      });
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
