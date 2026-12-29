import { validateApiKey } from '@/utils/api-auth';
import prisma from '@/utils/database';
import type { NextApiRequest, NextApiResponse } from 'next';

const MAX_SEARCH_RESULTS = 100;
const DEFAULT_PAGE_SIZE = 100;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });

  const apiKey = req.headers.authorization?.replace(/^Bearer\\s+/i, '');
  if (!apiKey) return res.status(401).json({ success: false, error: 'Missing API key' });

  const workspaceId = Number.parseInt(req.query.id as string, 10);
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0)
    return res.status(400).json({ success: false, error: 'Invalid workspace ID' });

  const rawSearch = Array.isArray(req.query.search) ? req.query.search[0] : req.query.search;
  const search = typeof rawSearch === 'string' ? rawSearch.trim().slice(0, 80) : '';
  const rawLimit = Array.isArray(req.query.limit) ? req.query.limit[0] : req.query.limit;
  const rawPage = Array.isArray(req.query.page) ? req.query.page[0] : req.query.page;
  const requestedLimit = Number(rawLimit);
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(Math.floor(requestedLimit), MAX_SEARCH_RESULTS)
    : DEFAULT_PAGE_SIZE;
  const requestedPage = Number(rawPage);
  const page = Number.isFinite(requestedPage) && requestedPage > 0
    ? Math.floor(requestedPage)
    : 1;
  const skip = (page - 1) * limit;

  try {
    const key = await validateApiKey(apiKey, workspaceId);
    if (!key) return res.status(401).json({ success: false, error: 'Invalid API key' });

    // Query from the workspace membership table directly. This avoids starting
    // from the global user table and evaluating a nested membership relation.
    const where = {
      workspaceGroupId: workspaceId,
      ...(search
        ? {
            user: {
              OR: [
                { username: { contains: search, mode: 'insensitive' as const } },
                { displayName: { contains: search, mode: 'insensitive' as const } },
              ],
            },
          }
        : {}),
    };

    const [members, total] = await Promise.all([
      prisma.workspaceMember.findMany({
        where,
        take: limit,
        skip,
        select: {
          user: {
            select: {
              userid: true,
              username: true,
              displayName: true,
              picture: true,
              roles: {
                where: { workspaceGroupId: workspaceId },
                select: { name: true },
                take: 1,
              },
            },
          },
        },
      }),
      prisma.workspaceMember.count({ where }),
    ]);

    const formattedMembers = members.map(({ user }) => ({
      userId: Number(user.userid),
      username: user.username,
      displayName: user.displayName ?? user.username,
      thumbnail: user.picture,
      role: user.roles[0] ? { name: user.roles[0].name } : null,
    }));

    return res.status(200).json({
      success: true,
      members: formattedMembers,
      total,
      limit,
      page,
      totalPages: Math.ceil(total / limit),
      ...(search ? { search, truncated: total > skip + members.length } : {}),
    });
  } catch (error) {
    console.error('Error in public workspace members API:', error);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}
