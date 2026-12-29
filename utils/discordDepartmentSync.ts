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
  const desiredUsers = new Map<
    bigint,
    {
      username: string;
      displayName: string;
      discordId: string;
      roleIds: Set<string>;
      departmentIds: Set<string>;
    }
  >();
  let skipped = 0;
  const matchedDepartmentIds = new Set<string>();
  const matchedRoleIds = new Set<string>();

  // Build the complete desired state in memory. Never issue database requests per Discord member.
  for (const member of members) {
    if (!member.robloxId || !/^\\d{1,20}$/.test(member.robloxId)) {
      skipped += 1;
      continue;
    }

    const memberDepartmentMatches = member.roleNames
      .map(normalizeRoleName)
      .map((name) => departmentByName.get(name))
      .filter((department): department is (typeof departments)[number] => Boolean(department));
    const memberRoleMatches = member.roleNames
      .map(normalizeRoleName)
      .map((name) => workspaceRoleByName.get(name))
      .filter((role): role is (typeof workspaceRoles)[number] => Boolean(role));

    if (!memberDepartmentMatches.length && !memberRoleMatches.length) continue;

    const userId = BigInt(member.robloxId);
    const username = member.robloxUsername?.trim() || `Roblox User ${member.robloxId}`;
    const current = desiredUsers.get(userId) ?? {
      username,
      displayName: member.displayName?.trim() || username,
      discordId: member.discordId,
      roleIds: new Set<string>(),
      departmentIds: new Set<string>(),
    };
    if (member.robloxUsername?.trim()) current.username = member.robloxUsername.trim();
    if (member.displayName?.trim()) current.displayName = member.displayName.trim();
    current.discordId = member.discordId;

    for (const role of memberRoleMatches) {
      current.roleIds.add(role.id);
      matchedRoleIds.add(role.id);
    }
    for (const department of memberDepartmentMatches) {
      current.departmentIds.add(department.id);
      matchedDepartmentIds.add(department.id);
    }
    desiredUsers.set(userId, current);
  }

  const userRows = [...desiredUsers.entries()];
  const userIds = userRows.map(([userId]) => userId);
  const existingUsers = userIds.length
    ? await prisma.user.findMany({ where: { userid: { in: userIds } }, select: { userid: true } })
    : [];
  const existingUserIds = new Set(existingUsers.map((user) => user.userid.toString()));
  const added = userRows.filter(([userId]) => !existingUserIds.has(userId.toString())).length;
  const updated = userRows.length - added;

  // Use parameterized, chunked SQL upserts: one database request per batch rather than
  // multiple Prisma requests for every linked Discord member.
  const executeBulk = async (
    table: string,
    columns: string[],
    rows: unknown[][],
    conflict: string,
    update: string,
  ) => {
    const batchSize = 300;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const batch = rows.slice(offset, offset + batchSize);
      const values: unknown[] = [];
      const tuples = batch.map((row) => {
        const placeholders = row.map((value) => {
          values.push(value);
          return `$${values.length}`;
        });
        return `(${placeholders.join(', ')})`;
      });
      const sql = `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES ${tuples.join(', ')} ON CONFLICT ${conflict} ${update}`;
      await prisma.$executeRawUnsafe(sql, ...values);
    }
  };

  const now = new Date();
  await executeBulk(
    'user',
    ['userid', 'username', 'displayName'],
    userRows.map(([userId, user]) => [userId.toString(), user.username, user.displayName]),
    '("userid")',
    'DO UPDATE SET "username" = COALESCE(EXCLUDED."username", "user"."username")',
  );

  await executeBulk(
    'workspaceMember',
    ['workspaceGroupId', 'userId', 'discordId', 'joinDate'],
    userRows.map(([userId, user]) => [workspaceGroupId, userId.toString(), user.discordId, now]),
    '("workspaceGroupId", "userId")',
    'DO UPDATE SET "discordId" = EXCLUDED."discordId"',
  );

  const roleRows = userRows.flatMap(([userId, user]) =>
    [...user.roleIds].map((roleId) => ({ roleId, userId })),
  );
  let roleMembershipsAdded = 0;
  if (roleRows.length) {
    for (let offset = 0; offset < roleRows.length; offset += 500) {
      const result = await prisma.roleMember.createMany({
        data: roleRows.slice(offset, offset + 500).map((row) => ({
          roleId: row.roleId,
          userId: row.userId,
          manuallyAdded: false,
        })),
        skipDuplicates: true,
      });
      roleMembershipsAdded += result.count;
    }

    // Keep the implicit user<->role relation used by existing permission queries in sync.
    await executeBulk(
      '_roleTouser',
      ['A', 'B'],
      roleRows.map((row) => [row.roleId, row.userId.toString()]),
      '("A", "B")',
      'DO NOTHING',
    );
  }

  const departmentRows = userRows.flatMap(([userId, user]) =>
    [...user.departmentIds].map((departmentId) => ({
      departmentId,
      workspaceGroupId,
      userId,
    })),
  );
  let departmentMembershipsAdded = 0;
  for (let offset = 0; offset < departmentRows.length; offset += 500) {
    const result = await prisma.departmentMember.createMany({
      data: departmentRows.slice(offset, offset + 500),
      skipDuplicates: true,
    });
    departmentMembershipsAdded += result.count;
  }

  const linked = userRows.length;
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
