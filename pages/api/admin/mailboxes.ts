import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import { validateCsrf } from '@/utils/csrf';
import prisma from '@/utils/database';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';
import type { NextApiResponse } from 'next';

function robloxAvatarUrl(robloxId: string | null | undefined): string | null {
  return robloxId
    ? `https://www.roblox.com/headshot-thumbnail/image?userId=${encodeURIComponent(robloxId)}&width=150&height=150&format=png`
    : null;
}

function discordAvatarUrl(discordId: string, avatar: string | null | undefined): string {
  if (avatar) {
    const extension = avatar.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.${extension}?size=128`;
  }
  const defaultAvatar = Number((BigInt(discordId) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${defaultAvatar}.png`;
}

async function requireOwner(req: AuthenticatedRequest, res: NextApiResponse) {
  // getSessionByToken already loads the owner flag with the session user.
  // Reuse that authenticated identity instead of opening another DB client
  // for every mailbox administration request.
  if (!req.auth.session?.user?.isOwner) {
    res.status(403).json({ success: false, error: 'Unauthorized' });
    return false;
  }
  return true;
}

export default withAuth(async (req: AuthenticatedRequest, res: NextApiResponse) => {
  if (!(await requireOwner(req, res))) return;
  try {
    if (req.method === 'GET') {
      if (String(req.query.available || '') === '1') {
        const available = await mailboxBackendRequest<{ mailboxes?: Array<{ email?: string }> }>(
          req,
          '/admin/mailboxes',
          'GET',
        );
        return res.json({
          success: true,
          mailboxes: (available.mailboxes || [])
            .map((item) => ({
              address: item.email || null,
            }))
            .filter((item) => item.address),
        });
      }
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
              user: { select: { userid: true, username: true, picture: true } },
            },
          })
        : [];
      const byDiscord = new Map(
        profiles.map((profile) => [profile.discordUserId.toString(), profile]),
      );
      const mailboxes = assignments.flatMap((item) => {
        const discordId = String(item.discord_id || '');
        if (!/^\d{15,25}$/.test(discordId) && !/^\d{1,20}$/.test(String(item.roblox_id || '')))
          return [];
        const profile = byDiscord.get(discordId);
        const row = {
          userId: profile?.user?.userid?.toString() || item.roblox_id || discordId,
          discordId,
          username:
            item.display_name ||
            item.roblox_username ||
            profile?.username ||
            item.discord_name ||
            profile?.user?.username ||
            (discordId ? `Discord user ${discordId}` : null) ||
            String(item.roblox_id || 'Unknown staff member'),
          picture:
            item.roblox_avatar ||
            profile?.user?.picture ||
            robloxAvatarUrl(item.roblox_id || profile?.user?.userid?.toString()) ||
            (/^\d{15,25}$/.test(discordId) ? discordAvatarUrl(discordId, profile?.avatar) : null),
          address: item.email || null,
          suspended: item.suspended === true,
        };
        if (
          query &&
          ![row.username, row.address, discordId, item.roblox_id].some((value) =>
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
    if (req.method === 'POST') {
      if (!validateCsrf(req, res))
        return res.status(403).json({ success: false, error: 'Invalid origin' });
      const action = String(req.body?.action || 'assign');
      const discordId = String(req.body?.discordId || '').trim();
      if (!/^\d{17,25}$/.test(discordId)) {
        return res
          .status(400)
          .json({ success: false, error: 'Select a valid linked Discord account.' });
      }
      if (action === 'create') {
        const username = String(req.body?.username || '')
          .trim()
          .toLowerCase();
        if (!/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/.test(username)) {
          return res.status(400).json({ success: false, error: 'Enter a valid mailbox username.' });
        }
        const result = await mailboxBackendRequest(req, '/admin/create', 'POST', {
          discordId,
          username,
        });
        return res.status(201).json({ success: true, mailbox: result });
      }
      const email = String(req.body?.email || '')
        .trim()
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, error: 'Select a valid existing mailbox.' });
      }
      const result = await mailboxBackendRequest(req, '/admin/assign', 'POST', {
        discordId,
        email,
      });
      return res.status(200).json({ success: true, mailbox: result });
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
          user: { select: { userid: true, username: true, picture: true } },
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
          picture:
            linked?.user?.picture ||
            robloxAvatarUrl(linked?.user?.userid?.toString()) ||
            discordAvatarUrl(discordId, linked?.avatar),
          address: result.email || null,
          suspended: result.suspended === true,
        },
      });
    }
    res.setHeader('Allow', 'GET, POST, PATCH');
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
