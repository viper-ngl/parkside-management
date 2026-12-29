import prisma from '@/utils/database';
import { invalidateWorkspacePermissions } from '@/utils/permissionsManager';

type BackendDepartmentSyncResponse = {
  success?: boolean;
  error?: string;
  guildId?: string;
  roles?: Array<{ id: string; name: string }>;
  members?: Array<{
    discordId: string;
    username: string;
    displayName: string;
    roleIds: string[];
    roleNames: string[];
    robloxId: string | null;
    robloxUsername: string | null;
  }>;
};

const normalizeRoleName = (value: string) => value.trim().toLocaleLowerCase('en-US');

export async function syncDiscordDepartmentMembers(workspaceGroupId: number) {
  const [departments, workspaceRoles, workspace] = await Promise.all([
    prisma.department.findMany({
      where: { workspaceGroupId },
      select: { id: true, name: true },
    }),
    prisma.role.findMany({
      where: { workspaceGroupId, isOwnerRole: false },
      select: { id: true, name: true, permissions: true },
    }),
    prisma.workspace.findUnique({
      where: { groupId: workspaceGroupId },
      select: { groupId: true },
    }),
  ]);

  if (!workspace) throw new Error('Workspace not found.');
  if (!departments.length && !workspaceRoles.length) {
    return {
      added: 0,
      updated: 0,
      checked: 0,
      linked: 0,
      skipped: 0,
      matchedDepartments: 0,
      matchedRoles: 0,
      roleMembershipsAdded: 0,
    };
  }

  const apiBase = (process.env.PARKSIDE_API_URL || '').trim().replace(/\/+$/, '');
  const botSecret = process.env.BOT_SECRET;
  if (!apiBase) throw new Error('PARKSIDE_API_URL is not configured.');
  if (!botSecret) throw new Error('BOT_SECRET is not configured.');

  // The Parkside bot returns live Discord role IDs/names and Bloxlink-linked Roblox IDs.
  // The backend keeps the Discord bot token and Bloxlink credentials private.
  const requestedNames = [
    ...new Set([
      ...departments.map((department) => department.name),
      ...workspaceRoles.map((role) => role.name),
    ]),
  ];
  const response = await fetch(`${apiBase}/api/management/discord/department-sync`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${botSecret}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ departmentNames: requestedNames }),
    signal: AbortSignal.timeout(30000),
  });

  const payload = (await response.json().catch(() => ({}))) as BackendDepartmentSyncResponse;
  if (!response.ok || payload.success !== true) {
    throw new Error(payload.error || `Parkside backend returned HTTP ${response.status}.`);
  }

  const departmentByName = new Map(
    departments.map((department) => [normalizeRoleName(department.name), department]),
  );
  const workspaceRoleByName = new Map(
    workspaceRoles.map((role) => [normalizeRoleName(role.name), role]),
  );
  const matchedDepartmentIds = new Set<string>();
  const matchedRoleIds = new Set<string>();
  const members = payload.members ?? [];
  let added = 0;
  let updated = 0;
  let linked = 0;
  let skipped = 0;
  let roleMembershipsAdded = 0;
  const desiredDepartmentMemberships = new Map<string, Set<bigint>>();

  for (const member of members) {
    if (!member.robloxId || !/^\d{1,20}$/.test(member.robloxId)) {
      skipped += 1;
      continue;
    }

    const memberDepartmentMatches = new Set(
      member.roleNames
        .map(normalizeRoleName)
        .map((name) => departmentByName.get(name))
        .filter((department): department is (typeof departments)[number] => Boolean(department)),
    );
    const memberRoleMatches = new Set(
      member.roleNames
        .map(normalizeRoleName)
        .map((name) => workspaceRoleByName.get(name))
        .filter((role): role is (typeof workspaceRoles)[number] => Boolean(role)),
    );
    if (!memberDepartmentMatches.size && !memberRoleMatches.size) continue;

    const userId = BigInt(member.robloxId);
    const username = member.robloxUsername?.trim() || `Roblox User ${member.robloxId}`;
    const existingUser = await prisma.user.findUnique({
      where: { userid: userId },
      select: { userid: true, username: true },
    });

    await prisma.user.upsert({
      where: { userid: userId },
      create: {
        userid: userId,
        username,
        displayName: member.displayName?.trim() || username,
      },
      update: {
        ...(member.robloxUsername ? { username: member.robloxUsername } : {}),
      },
    });

    await prisma.workspaceMember.upsert({
      where: {
        workspaceGroupId_userId: {
          workspaceGroupId,
          userId,
        },
      },
      create: {
        workspaceGroupId,
        userId,
        discordId: member.discordId,
        joinDate: new Date(),
      },
      update: { discordId: member.discordId },
    });

    if (!existingUser) added += 1;
    else updated += 1;
    linked += 1;

    for (const role of memberRoleMatches) {
      matchedRoleIds.add(role.id);

      // Keep the implicit user<->role relation in sync without a nested Prisma
      // write. Nested relation writes require a transaction, which the Neon
      // HTTP adapter used by the Cloudflare Worker does not support.
      await prisma.$executeRaw`
        INSERT INTO "_roleTouser" ("A", "B")
        VALUES (${role.id}::uuid, ${userId})
        ON CONFLICT ("A", "B") DO NOTHING
      `;

      const result = await prisma.roleMember.createMany({
        data: [{ roleId: role.id, userId, manuallyAdded: false }],
        skipDuplicates: true,
      });
      roleMembershipsAdded += result.count;
    }

    for (const department of memberDepartmentMatches) {
      matchedDepartmentIds.add(department.id);
      const ids = desiredDepartmentMemberships.get(department.id) ?? new Set<bigint>();
      ids.add(userId);
      desiredDepartmentMemberships.set(department.id, ids);
    }
  }

  let departmentMembershipsAdded = 0;
  for (const [departmentId, userIds] of desiredDepartmentMemberships) {
    const records = [...userIds].map((userId) => ({
      departmentId,
      workspaceGroupId,
      userId,
    }));
    const result = await prisma.departmentMember.createMany({
      data: records,
      skipDuplicates: true,
    });
    departmentMembershipsAdded += result.count;
  }

  if (matchedRoleIds.size) invalidateWorkspacePermissions(workspaceGroupId);

  return {
    added,
    updated,
    checked: members.length,
    linked,
    skipped,
    departmentMembershipsAdded,
    matchedDepartments: matchedDepartmentIds.size,
    matchedRoles: matchedRoleIds.size,
    roleMembershipsAdded,
    guildId: payload.guildId ?? null,
    discordRoles: (payload.roles ?? []).filter((role) =>
      requestedNames.some((name) => normalizeRoleName(name) === normalizeRoleName(role.name)),
    ),
  };
}
