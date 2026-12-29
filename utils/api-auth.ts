import prisma from '@/utils/database';

// Kept for compatibility with existing API-key deletion call sites.
// PostgreSQL is authoritative, so deleting the row immediately revokes the key.
export async function revokeApiKeyCache(_apiKey: string): Promise<void> {
  // No cache marker is needed because validation always queries PostgreSQL.
}

// Validate API key for a given workspace.
export async function validateApiKey(apiKey: string, workspaceId: string | number) {
  if (!apiKey || !apiKey.startsWith('orbit_')) return null;

  const numericWorkspaceId =
    typeof workspaceId === 'string' ? Number.parseInt(workspaceId, 10) : workspaceId;

  if (!Number.isSafeInteger(numericWorkspaceId) || numericWorkspaceId <= 0) return null;

  const key = await prisma.apiKey.findUnique({
    where: {
      key: apiKey,
    },
  });

  if (!key) return null;

  if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) return null;
  if (key.workspaceGroupId !== numericWorkspaceId) return null;

  // Do not launch a fire-and-forget Prisma write from a Worker request.
  // The adapter is request-scoped; detached work can outlive the request
  // context, open another connection, and push the Worker over its CPU budget.
  return key;
}
