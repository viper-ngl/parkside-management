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
    select: { isOwner: true, discordUser: { select: { discordUserId: true } } },
  });
  const discordId = identity?.discordUser?.discordUserId?.toString();

  if (!discordId) {
    const error = new Error('Link your Discord account before using Parkside Mail.');
    (error as Error & { status?: number }).status = 409;
    throw error;
  }

  const ownerQuery = identity?.isOwner
    ? (path.includes('?') ? '&' : '?') + 'portal_owner=true'
    : '';
  return backendRequest<T>(`/mail${path}${ownerQuery}`, method, body, {
    'x-discord-id': discordId,
  });
}

export function mailboxErrorStatus(error: unknown): number {
  const status = Number((error as { status?: unknown })?.status);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}
