import type { AuthenticatedRequest } from '@/lib/withAuth';
import prisma from '@/utils/database';
import { backendRequest } from '@/utils/parksideBackend';

// Mailbox credentials and assignment state remain exclusively in the Parkside backend.
export async function mailboxBackendRequest<T>(
  req: AuthenticatedRequest,
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  body?: unknown,
): Promise<T> {
  const identity = await prisma.user.findUnique({
    where: { userid: req.auth.userId },
    select: { userid: true, isOwner: true, discordUser: { select: { discordUserId: true } } },
  });
  const discordId = identity?.discordUser?.discordUserId?.toString();
  const robloxId = identity?.userid?.toString();
  const ownerAdminRequest = identity?.isOwner === true && path.startsWith('/admin/');
  // Owner administration does not require a workspace-rank lookup. Avoid an
  // unnecessary Neon query on every mailbox admin action, especially PATCH.
  let groupRank = 0;
  if (!ownerAdminRequest) {
    const configuredGroupId = Number.parseInt(process.env.PARKSIDE_GROUP_ID || '993201720', 10);
    if (Number.isSafeInteger(configuredGroupId) && configuredGroupId > 0) {
      const groupMembership = await prisma.rank.findUnique({
        where: {
          userId_workspaceGroupId: {
            userId: req.auth.userId,
            workspaceGroupId: configuredGroupId,
          },
        },
        select: { rankId: true },
      });
      groupRank = Number(groupMembership?.rankId ?? 0);
    }
  }

  // Owner-only administration endpoints are authorized by the backend's
  // owner flag and bot-secret channel, so an unlinked owner can still manage
  // mailbox assignments. Personal mailbox endpoints accept the verified Roblox identity; Discord remains optional.
  if (!discordId && !robloxId && !ownerAdminRequest) {
    const error = new Error(
      'Your Management account must have a verified Roblox identity to use Parkside Mail.',
    );
    (error as Error & { status?: number }).status = 409;
    throw error;
  }

  const [pathname, rawQuery = ''] = path.split('?');
  const query = new URLSearchParams(rawQuery);
  // Admin endpoints use the backend's explicit email contract. Personal
  // mailbox endpoints use mailbox; translating admin payloads here silently
  // strips the address required by grant/assignment handlers.
  const isAdminEndpoint = pathname.startsWith('/admin/');
  if (!isAdminEndpoint) {
    if (query.has('email') && !query.has('mailbox')) {
      query.set('mailbox', query.get('email') || '');
    }
    query.delete('email');
  }

  const forwardedBody =
    body && typeof body === 'object' && !Array.isArray(body)
      ? { ...(body as Record<string, unknown>) }
      : body;
  if (!isAdminEndpoint && forwardedBody && typeof forwardedBody === 'object') {
    const payload = forwardedBody as Record<string, unknown>;
    if (typeof payload.email === 'string' && !payload.mailbox) {
      payload.mailbox = payload.email;
    }
    delete payload.email;
  }

  if (ownerAdminRequest) query.set('portal_owner', 'true');
  const queryString = query.toString();
  const normalizedPath = pathname + (queryString ? `?${queryString}` : '');
  return backendRequest<T>(`/mail${normalizedPath}`, method, forwardedBody, {
    ...(discordId ? { 'x-discord-id': discordId } : {}),
    ...(robloxId ? { 'x-roblox-id': robloxId } : {}),
    'x-group-rank': String(Number.isSafeInteger(groupRank) ? groupRank : 0),
  });
}

export function mailboxErrorStatus(error: unknown): number {
  const status = Number((error as { status?: unknown })?.status);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}
