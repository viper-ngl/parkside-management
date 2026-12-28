import prisma from '@/utils/database';
import { backendRequest } from '@/utils/parksideBackend';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

async function resolveDiscordId(userId: string | number | bigint): Promise<string> {
  try {
    const linked = await backendRequest<{
      connection?: { discord_id?: string | number | null } | null;
    }>(
      '/portal/account-connections/discord/' + encodeURIComponent(String(userId)),
      'GET',
    );
    const value = linked.connection?.discord_id;
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value);
    }
  } catch (error) {
    // Older accounts may still have their Discord connection in the legacy Prisma relation.
    const status = Number((error as { status?: unknown })?.status);
    if (!status || status >= 500) throw error;
  }

  const legacy = await prisma.user.findUnique({
    where: { userid: BigInt(userId) },
    select: { discordUser: { select: { discordUserId: true } } },
  });
  return legacy?.discordUser?.discordUserId?.toString() || '';
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  let discordId: string;
  try {
    discordId = await resolveDiscordId((req as any).auth.userId);
  } catch (error: any) {
    const status = Number(error?.status) || 502;
    console.error('[Careers Job Builder] Discord identity lookup failed:', {
      status,
      message: error?.message,
    });
    return res.status(status).json({
      success: false,
      error: 'Unable to verify your linked Discord account right now.',
    });
  }

  if (!discordId) {
    return res.status(409).json({
      success: false,
      error: 'Link your Discord account before managing Careers positions.',
    });
  }

  const base = '/jobs/manage';
  const query = '?discord_id=' + encodeURIComponent(discordId);

  try {
    if (req.method === 'GET') {
      const data = await backendRequest<any>(base + query, 'GET');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(data);
    }

    if (req.method === 'POST') {
      const body = req.body;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        !String(body.title || '').trim()
      ) {
        return res.status(400).json({ success: false, error: 'A position title is required.' });
      }
      const data = await backendRequest<any>(base + query, 'POST', body);
      return res.status(200).json(data);
    }

    if (req.method === 'PATCH') {
      const id = String(req.body?.id || '');
      if (!/^(?:\d{1,15}|[a-f0-9]{24})$/i.test(id)) {
        return res.status(400).json({ success: false, error: 'A valid position ID is required.' });
      }
      const { id: ignoredId, ...updates } = req.body;
      void ignoredId;
      const data = await backendRequest<any>(
        base + '/' + encodeURIComponent(id) + query,
        'PATCH',
        updates,
      );
      return res.status(200).json(data);
    }

    if (req.method === 'DELETE') {
      const id = typeof req.query.id === 'string' ? req.query.id : '';
      if (!/^(?:\d{1,15}|[a-f0-9]{24})$/i.test(id)) {
        return res.status(400).json({ success: false, error: 'A valid position ID is required.' });
      }
      await backendRequest<any>(base + '/' + encodeURIComponent(id) + query, 'DELETE');
      return res.status(200).json({ success: true });
    }

    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (error: any) {
    const status = Number(error?.status) || 502;
    console.error('[Careers Job Builder] Backend request failed:', error);
    return res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'The Careers service is unavailable.',
    });
  }
}

export default withPermissionCheck(handler, ['applications.manage']);
