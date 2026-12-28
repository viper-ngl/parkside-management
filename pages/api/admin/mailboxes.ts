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

async function requireOwner(req: AuthenticatedRequest, res: NextApiResponse) {
  const user = await prisma.user.findUnique({
    where: { userid: req.auth.userId },
    select: { isOwner: true },
  });
  if (!user?.isOwner) {
    res.status(403).json({ success: false, error: 'Unauthorized' });
    return false;
  }
  return true;
}

export default withAuth(async (req: AuthenticatedRequest, res: NextApiResponse) => {
  if (!(await requireOwner(req, res))) return;
  try {
    if (req.method === 'GET') {
      const raw = Array.isArray(req.query.q) ? req.query.q[0] : req.query.q;
      const query = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
      const result = await mailboxBackendRequest<{ assignments?: Array<any> }>(
        req,
        '/admin/assignments',
        'GET',
      );
      const assignments = result.assignments ?? [];
      const discordIds = assignments
        .map((item) => String(item.discord_id || ''))
        .filter((id) => /^\d{15,25}$/.test(id));
      const profiles = discordIds.length
        ? await prisma.discordUser.findMany({
            where: { discordUserId: { in: discordIds.map((id) => BigInt(id)) } },
            select: {
              discordUserId: true,
              username: true,
              avatar: true,
              user: { select: { userid: true, username: true } },
            },
          })
        : [];
      const byDiscord = new Map(
        profiles.map((profile) => [profile.discordUserId.toString(), profile]),
      );
      const mailboxes = assignments.flatMap((item) => {
        const discordId = String(item.discord_id || '');
        if (!/^\d{15,25}$/.test(discordId)) return [];
        const profile = byDiscord.get(discordId);
        const row = {
          // Discord is the identity source for mailbox access and profile art.
          // Keep Roblox username as a readable fallback for older assignments.
          userId: profile?.user?.userid?.toString() || item.roblox_id || discordId,
          discordId,
          username:
            profile?.username ||
            item.discord_name ||
            profile?.user?.username ||
            item.roblox_username ||
            discordId,
          picture: discordAvatarUrl(discordId, profile?.avatar),
          address: item.email || null,
          suspended: item.suspended === true,
        };
        if (
          query &&
          ![row.username, row.address, discordId].some((value) =>
            String(value || '')
              .toLowerCase()
              .includes(query),
          )
        )
          return [];
        return [row];
      });
      return res.json({ success: true, enabled: true, mailboxes });
    }
    if (req.method === 'PATCH') {
      if (!validateCsrf(req, res))
        return res.status(403).json({ success: false, error: 'Invalid origin' });
      const discordId = String(req.body?.discordId || '');
      if (!/^\d{15,25}$/.test(discordId) || typeof req.body?.suspended !== 'boolean') {
        return res.status(400).json({ success: false, error: 'Invalid request' });
      }
      const linked = await prisma.discordUser.findUnique({
        where: { discordUserId: BigInt(discordId) },
        select: {
          username: true,
          avatar: true,
          user: { select: { userid: true, username: true } },
        },
      });
      const result = await mailboxBackendRequest<any>(req, `/admin/assign/${discordId}`, 'PATCH', {
        suspended: req.body.suspended,
      });
      return res.json({
        success: true,
        mailbox: {
          discordId,
          userId: linked?.user?.userid.toString() || discordId,
          username:
            linked?.username ||
            String(
              result.discord_name || linked?.user?.username || result.roblox_username || discordId,
            ),
          picture: discordAvatarUrl(discordId, linked?.avatar),
          address: result.email || null,
          suspended: result.suspended === true,
        },
      });
    }
    res.setHeader('Allow', 'GET, PATCH');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (error: any) {
    console.error('[Mail administration] Backend request failed:', {
      method: req.method,
      status: error?.status,
      message: error?.message,
    });
    return res.status(mailboxErrorStatus(error)).json({
      success: false,
      error: error?.message || 'Mail administration is temporarily unavailable.',
    });
  }
});
