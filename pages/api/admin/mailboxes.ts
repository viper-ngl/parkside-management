import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import { validateCsrf } from '@/utils/csrf';
import prisma from '@/utils/database';
import { mailboxBackendRequest, mailboxErrorStatus } from '@/utils/mailbox/backend';
import type { NextApiResponse } from 'next';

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
              user: { select: { userid: true, username: true, picture: true } },
            },
          })
        : [];
      const byDiscord = new Map(
        profiles.map((profile) => [profile.discordUserId.toString(), profile]),
      );
      const mailboxes = assignments.flatMap((item) => {
        const discordId = String(item.discord_id || '');
        if (!/^\\d{15,25}$/.test(discordId)) return [];
        const profile = byDiscord.get(discordId)?.user;
        const row = {
          // The backend assignment is authoritative even if the linked profile
          // has not yet been mirrored into the Management database.
          userId: item.roblox_id || discordId,
          discordId,
          username:
            profile?.username ||
            item.roblox_username ||
            item.discord_name ||
            discordId,
          picture: profile?.picture || null,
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
      if (!/^\\d{15,25}$/.test(discordId) || typeof req.body?.suspended !== 'boolean') {
        return res.status(400).json({ success: false, error: 'Invalid request' });
      }
      const linked = await prisma.discordUser.findUnique({
        where: { discordUserId: BigInt(discordId) },
        select: {
          user: { select: { userid: true, username: true, picture: true } },
        },
      });
      const result = await mailboxBackendRequest<any>(
        req,
        `/admin/assign/${discordId}`,
        'PATCH',
        { suspended: req.body.suspended },
      );
      return res.json({
        success: true,
        mailbox: {
          discordId,
          userId: linked?.user?.userid.toString() || discordId,
          username:
            linked?.user?.username ||
            String(result.roblox_username || result.discord_name || discordId),
          picture: linked?.user?.picture || null,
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
