import prisma from '@/utils/database';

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
  const [departments, workspace] = await Promise.all([
    prisma.department.findMany({
      where: { workspaceGroupId },
      select: { id: true, name: true },
    }),
    prisma.workspace.findUnique({
      where: { groupId: workspaceGroupId },
      select: { groupId: true },
    }),
  ]);

  if (!workspace) throw new Error('Workspace not found.');
  if (!departments.length) {
    return { added: 0, updated: 0, checked: 0, linked: 0, skipped: 0, matchedDepartments: 0 };
  }

  const apiBase = (process.env.PARKSIDE_API_URL || '').trim().replace(/\/+$/, '');
  const botSecret = process.env.BOT_SECRET;
  if (!apiBase) throw new Error('PARKSIDE_API_URL is not configured.');
  if (!botSecret) throw new Error('BOT_SECRET is not configured.');

  const response = await fetch(`${apiBase}/api/management/discord/department-sync`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${botSecret}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ departmentNames: departments.map((department) => department.name) }),
    signal: AbortSignal.timeout(30000),
  });

  const payload = (await response.json().catch(() => ({}))) as BackendDepartmentSyncResponse;
  if (!response.ok || payload.success !== true) {
    throw new Error(payload.error || `Parkside backend returned HTTP ${response.status}.`);
  }

  const departmentByName = new Map(
    departments.map((department) => [normalizeRoleName(department.name), department]),
  );
  const matchedDepartmentIds = new Set<string>();
  const members = payload.members ?? [];
  let added = 0;
  let updated = 0;
  let linked = 0;
  let skipped = 0;
  const desiredMemberships = new Map<string, Set<bigint>>();

  for (const member of members) {
    if (!member.robloxId || !/^\d{1,20}$/.test(member.robloxId)) {
      skipped += 1;
      continue;
    }

    const memberDepartments = new Set(
      member.roleNames
        .map(normalizeRoleName)
        .map((name) => departmentByName.get(name))
        .filter((department): department is (typeof departments)[number] => Boolean(department)),
    );
    if (!memberDepartments.size) continue;

    const userId = BigInt(member.robloxId);
    const username = member.robloxUsername?.trim() || `Roblox User ${member.robloxId}`;
    const existingUser = await prisma.user.findUnique({
      where: { userid: userId },
      select: { userid: true, username: true },
    });

    await prisma.user.upsert({
      where: { userid: userId },
      create: { userid: userId, username },
      update: member.robloxUsername ? { username: member.robloxUsername } : {},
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

    for (const department of memberDepartments) {
      matchedDepartmentIds.add(department.id);
      const ids = desiredMemberships.get(department.id) ?? new Set<bigint>();
      ids.add(userId);
      desiredMemberships.set(department.id, ids);
    }
  }

  let membershipsAdded = 0;
  for (const [departmentId, userIds] of desiredMemberships) {
    const records = [...userIds].map((userId) => ({
      departmentId,
      workspaceGroupId,
      userId,
    }));
    const result = await prisma.departmentMember.createMany({
      data: records,
      skipDuplicates: true,
    });
    membershipsAdded += result.count;
  }

  return {
    added,
    updated,
    checked: members.length,
    linked,
    skipped,
    membershipsAdded,
    matchedDepartments: matchedDepartmentIds.size,
    guildId: payload.guildId ?? null,
  };
}
