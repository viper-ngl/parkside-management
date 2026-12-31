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
  return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(discordId) >> 22n) % 6n)}.png`;
}

async function requireOwner(req: AuthenticatedRequest, res: NextApiResponse) {
  const owner = await prisma.user.findUnique({
    where: { userid: req.auth.userId },
    select: { isOwner: true },
  });
  if (!owner?.isOwner) {
    res.status(403).json({ success: false, error: 'Owner access required.' });
    return false;
  }
  return true;
}

export default withAuth(async (req: AuthenticatedRequest, res: NextApiResponse) => {
  if (!(await requireOwner(req, res))) return;
  try {
    if (req.method === 'GET') {
      const q = String(req.query.q || '').trim();
      if (q) {
        const people = await prisma.discordUser.findMany({
          where: {
            OR: [
              { username: { contains: q, mode: 'insensitive' } },
              { user: { username: { contains: q, mode: 'insensitive' } } },
              ...(/^\d{15,20}$/.test(q) ? [{ discordUserId: BigInt(q) }] : []),
            ],
          },
          take: 30,
          orderBy: { username: 'asc' },
          select: {
            discordUserId: true,
            username: true,
            avatar: true,
            user: {
              select: {
                userid: true,
                username: true,
                picture: true,
                ranks: {
                  where: { workspaceGroupId: 993201720 },
                  select: { rankId: true },
                },
              },
            },
          },
        });
        return res.json({
          success: true,
          people: people.map((person) => ({
            discordId: person.discordUserId.toString(),
            discordUsername: person.username,
            username: person.user?.username || person.username,
            robloxId: person.user?.userid.toString() || null,
            picture:
              person.user?.picture ||
              robloxAvatarUrl(person.user?.userid.toString()) ||
              discordAvatarUrl(person.discordUserId.toString(), person.avatar),
            rankId: person.user?.ranks?.[0]?.rankId.toString() || null,
          })),
        });
      }

      const result = await mailboxBackendRequest<{
        shared?: Array<{
          email: string;
          members: Array<{
            discord_id?: string | null;
            discord_name?: string;
            roblox_id?: string | null;
            roblox_username?: string | null;
            display_name?: string | null;
            roblox_avatar?: string | null;
            group_rank?: number;
            group_rank_name?: string | null;
            group_role?: string | null;
          }>;
        }>;
      }>(req, '/admin/shared', 'GET');
      const shared = result.shared ?? [];
      const ids: string[] = [
        ...new Set(
          shared.flatMap((entry) =>
            entry.members.map((member) => String(member.discord_id || '')).filter(Boolean),
          ),
        ),
      ];
      const profiles = ids.length
        ? await prisma.discordUser.findMany({
            where: {
              discordUserId: { in: ids.filter((id) => /^\d{15,20}$/.test(id)).map(BigInt) },
            },
            select: {
              discordUserId: true,
              username: true,
              avatar: true,
              user: {
                select: {
                  userid: true,
                  username: true,
                  picture: true,
                  ranks: { where: { workspaceGroupId: 993201720 }, select: { rankId: true } },
                },
              },
            },
          })
        : [];
      const byId = new Map(profiles.map((profile) => [profile.discordUserId.toString(), profile]));
      const grants = shared.flatMap((entry) =>
        entry.members.map((member) => {
          const discordId = String(member.discord_id);
          const profile = byId.get(discordId);
          return {
            discordId,
            email: entry.email,
            username:
              profile?.user?.username ||
              member.roblox_username ||
              member.display_name ||
              profile?.username ||
              member.discord_name ||
              discordId,
            robloxId: member.roblox_id || profile?.user?.userid?.toString() || null,
            rankId:
              (member.group_rank && String(member.group_rank)) ||
              profile?.user?.ranks?.[0]?.rankId?.toString() ||
              null,
            groupRole: member.group_rank_name || member.group_role || null,
            avatarUrl:
              member.roblox_avatar ||
              profile?.user?.picture ||
              robloxAvatarUrl(member.roblox_id || profile?.user?.userid?.toString()) ||
              (/^\d{15,20}$/.test(discordId) ? discordAvatarUrl(discordId, profile?.avatar) : null),
          };
        }),
      );
      return res.json({ success: true, grants });
    }

    if (req.method === 'POST') {
      if (!validateCsrf(req, res))
        return res.status(403).json({ success: false, error: 'Invalid origin' });
      const email = String(req.body?.email || '')
        .trim()
        .toLowerCase();
      const department = String(req.body?.department || '').trim();
      const discordIds: string[] = Array.isArray(req.body?.discordIds)
        ? [...new Set<string>(req.body.discordIds.map((id: unknown) => String(id).trim()))]
        : [];
      if (
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !discordIds.length ||
        discordIds.length > 100 ||
        discordIds.some((id: string) => !/^\d{17,20}$/.test(id))
      ) {
        return res.status(400).json({
          success: false,
          error: 'Select an existing mailbox and at least one valid Discord account.',
        });
      }
      const result = await mailboxBackendRequest<{ success?: boolean; assigned?: number }>(
        req,
        '/admin/shared',
        'POST',
        { email, department, discordIds },
      );
      return res.json({ success: true, granted: result.assigned ?? discordIds.length });
    }

    if (req.method === 'DELETE') {
      if (!validateCsrf(req, res))
        return res.status(403).json({ success: false, error: 'Invalid origin' });
      const email = String(req.body?.email || '')
        .trim()
        .toLowerCase();
      const discordId = String(req.body?.discordId || '').trim();
      if (!/^\d{17,20}$/.test(discordId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, error: 'Invalid mailbox access record.' });
      }
      await mailboxBackendRequest(
        req,
        `/admin/shared/${encodeURIComponent(email)}/${encodeURIComponent(discordId)}`,
        'DELETE',
      );
      return res.json({ success: true });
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
