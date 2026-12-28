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
        const profile = byDiscord.get(discordId);
        if (!profile?.user) return [];
        const row = {
          userId: profile.user.userid.toString(),
          username: profile.user.username || item.roblox_username || item.discord_name || discordId,
          picture: profile.user.picture,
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
      const rawId = req.body?.userId;
      if (
        (typeof rawId !== 'string' && typeof rawId !== 'number') ||
        typeof req.body?.suspended !== 'boolean'
      ) {
        return res.status(400).json({ success: false, error: 'Invalid request' });
      }
      let userId: bigint;
      try {
        userId = BigInt(rawId);
      } catch {
        return res.status(400).json({ success: false, error: 'Invalid user id' });
      }
      if (userId <= 0n) return res.status(400).json({ success: false, error: 'Invalid user id' });
      if (userId === req.auth.userId && req.body.suspended)
        return res
          .status(400)
          .json({ success: false, error: 'You cannot suspend your own mailbox' });
      const linked = await prisma.discordUser.findUnique({
        where: { robloxUserId: userId },
        select: {
          discordUserId: true,
          user: { select: { userid: true, username: true, picture: true } },
        },
      });
      if (!linked?.user)
        return res
          .status(404)
          .json({ success: false, error: 'User does not have a linked Discord account' });
      const result = await mailboxBackendRequest<any>(
        req,
        `/admin/assign/${linked.discordUserId.toString()}`,
        'PATCH',
        { suspended: req.body.suspended },
      );
      return res.json({
        success: true,
        mailbox: {
          userId: linked.user.userid.toString(),
          username: linked.user.username || String(linked.user.userid),
          picture: linked.user.picture,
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
    return res
      .status(mailboxErrorStatus(error))
      .json({
        success: false,
        error: error?.message || 'Mail administration is temporarily unavailable.',
      });
  }
});
