import { createHash } from 'node:crypto';

import { safeEqual } from '@/lib/security';
import prisma from '@/utils/database';
import type { NextApiRequest, NextApiResponse } from 'next';

function externalSessionUuid(workspaceGroupId: number, externalId: string) {
  const hex = createHash('sha256')
    .update(`parkside-discord-session:${workspaceGroupId}:${externalId}`)
    .digest('hex')
    .slice(0, 32)
    .split('');
  hex[12] = '5';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function asDiscordId(value: unknown) {
  const id = String(value ?? '').trim();
  return /^\d{15,25}$/.test(id) ? BigInt(id) : null;
}

async function findWorkspaceUser(discordId: unknown, username: unknown, robloxUserId?: unknown) {
  const directRobloxId = String(robloxUserId ?? '').trim();
  if (/^\\d{1,20}$/.test(directRobloxId)) {
    const directUser = await prisma.user.findUnique({
      where: { userid: BigInt(directRobloxId) },
      select: { userid: true },
    });
    if (directUser?.userid) return directUser.userid;
  }

  const id = asDiscordId(discordId);
  if (id) {
    const linked = await prisma.discordUser.findUnique({
      where: { discordUserId: id },
      select: { robloxUserId: true },
    });
    if (linked?.robloxUserId) return linked.robloxUserId;
  }

  const name = String(username ?? '').trim();
  if (!name) return null;
  const user = await prisma.user.findFirst({
    where: { username: { equals: name, mode: 'insensitive' } },
    select: { userid: true },
  });
  return user?.userid ?? null;
}

// Receives idempotent session upserts from the primary Parkside Discord bot.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const expected = process.env.BOT_SECRET || '';
  const supplied = req.headers['x-bot-secret'];
  if (!expected || typeof supplied !== 'string' || !safeEqual(supplied, expected)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  const body = req.body || {};
  const workspaceGroupId = Number(body.workspaceGroupId);
  const externalId = String(body.session_id || '').trim();
  const startsAt = Number(body.starts_at);
  const endsAt = Number(body.ends_at);
  const label = String(body.label || 'Parkside Shift')
    .trim()
    .slice(0, 100);
  const hostName = String(body.host || '')
    .trim()
    .slice(0, 64);
  const cohostName = String(body.cohost || '')
    .trim()
    .slice(0, 64);
  const gameId = String(body.game_id || '').trim();
  const ended = body.ended === true;

  if (
    !Number.isSafeInteger(workspaceGroupId) ||
    workspaceGroupId <= 0 ||
    !externalId ||
    externalId.length > 100 ||
    !Number.isFinite(startsAt) ||
    !Number.isFinite(endsAt) ||
    startsAt <= 0 ||
    endsAt <= startsAt ||
    !/^\d{1,20}$/.test(gameId)
  ) {
    return res.status(400).json({ success: false, error: 'Invalid session payload' });
  }

  try {
    const workspace = await prisma.workspace.findUnique({
      where: { groupId: workspaceGroupId },
      select: { groupId: true },
    });
    if (!workspace) {
      return res.status(404).json({ success: false, error: 'Workspace not found' });
    }

    const normalizedType = /training/i.test(label) ? 'training' : 'shift';
    let sessionType = await prisma.sessionType.findFirst({
      where: { workspaceGroupId, name: label },
    });
    if (!sessionType) {
      sessionType = await prisma.sessionType.create({
        data: {
          workspaceGroupId,
          name: label,
          description: 'Synchronized from the Parkside Discord bot.',
          gameId: BigInt(gameId),
          allowUnscheduled: true,
          statues: [],
          slots: [{ name: 'Host' }, { name: 'Co-Host' }],
        },
      });
    }

    // Keep the Orbit session type's Roblox experience current even when the
    // type was created before the Discord bot began sending game IDs.
    await prisma.sessionType.update({
      where: { id: sessionType.id },
      data: { gameId: BigInt(gameId) },
    });

    const hostUserId = await findWorkspaceUser(body.host_discord_id, hostName, body.host_roblox_id);
    const cohostUserId = await findWorkspaceUser(
      body.cohost_discord_id,
      cohostName,
      body.cohost_roblox_id,
    );
    const sessionId = externalSessionUuid(workspaceGroupId, externalId);
    const startDate = new Date(startsAt * 1000);
    const endDate = new Date(endsAt * 1000);
    const duration = Math.max(1, Math.round((endsAt - startsAt) / 60));
    const endedAt = ended
      ? new Date(Number(body.ended_at || Math.floor(Date.now() / 1000)) * 1000)
      : null;

    await prisma.session.upsert({
      where: { id: sessionId },
      create: {
        id: sessionId,
        date: startDate,
        startedAt: null,
        ended: endedAt,
        duration,
        sessionTypeId: sessionType.id,
        name: label,
        type: normalizedType,
        ownerId: hostUserId,
        archived: false,
        cancelled: false,
      },
      update: {
        date: startDate,
        ended: endedAt,
        duration,
        sessionTypeId: sessionType.id,
        name: label,
        type: normalizedType,
        ownerId: hostUserId,
        cancelled: false,
      },
    });

    // Keep the two bot-managed assignment slots in step with Discord. Other
    // workspace assignments are left untouched.
    await prisma.sessionUser.deleteMany({
      where: {
        sessionid: sessionId,
        roleID: { in: ['Discord Host', 'Discord Co-Host'] },
      },
    });

    const assignments = [];
    if (hostUserId) {
      assignments.push({
        userid: hostUserId,
        sessionid: sessionId,
        roleID: 'Discord Host',
        slot: 0,
      });
    }
    if (cohostUserId) {
      assignments.push({
        userid: cohostUserId,
        sessionid: sessionId,
        roleID: 'Discord Co-Host',
        slot: 1,
      });
    }
    if (assignments.length) {
      await prisma.sessionUser.createMany({
        data: assignments,
        skipDuplicates: true,
      });
    }

    return res.status(200).json({
      success: true,
      sessionId,
      hostLinked: Boolean(hostUserId),
      cohostLinked: Boolean(cohostUserId),
      ended,
    });
  } catch (error) {
    console.error('[Internal Discord Session Sync] Failed', {
      workspaceGroupId,
      externalId,
      error,
    });
    return res.status(502).json({
      success: false,
      error: error instanceof Error ? error.message : 'Session synchronization failed.',
    });
  }
}
