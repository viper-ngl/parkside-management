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

  const ownerQuery = ownerAdminRequest
    ? (path.includes('?') ? '&' : '?') + 'portal_owner=true'
    : '';
  return backendRequest<T>(`/mail${path}${ownerQuery}`, method, body, {
    ...(discordId ? { 'x-discord-id': discordId } : {}),
    ...(robloxId ? { 'x-roblox-id': robloxId } : {}),
  });
}

export function mailboxErrorStatus(error: unknown): number {
  const status = Number((error as { status?: unknown })?.status);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}
