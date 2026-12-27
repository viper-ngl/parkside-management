import cache from '@/utils/cache';
import { fetchworkspace } from '@/utils/configEngine';
import prisma from '@/utils/database';
import { logAudit } from '@/utils/logs';
import { invalidateWorkspacePermissions, withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';
import * as noblox from 'noblox.js';

type Data = {
  success: boolean;
  error?: string;
};

const KNOWN_PERMISSIONS = new Set([
  // Workspace administration and member management.
  'admin',
  'view_wall',
  'post_on_wall',
  'post_wall_comments',
  'add_wall_photos',
  'delete_wall_posts',
  'edit_sticky_post',
  'view_members',
  'view_member_profiles',
  'manage_members',
  'edit_member_details',
  'assign_department_members',
  'suspend_users',
  'view_staff_config',
  'create_staff_config',
  'edit_staff_config',
  'reset_activity',
  'manage_activity',
  'manage_sessions',
  'view_entire_groups_activity',
  'activity_adjustments',
  'record_notices',
  'create_entitlements',
  'manage_entitlements',
  'create_inactivity_notices',
  'manage_inactivity_notices',
  'moderate_user_documents',
  'moderate_documents',
  'manage_apikeys',
  'manage_features',
  'workspace_customisation',
  'view_audit_logs',

  // Saved views and documents.
  'use_views',
  'create_views',
  'edit_views',
  'delete_views',
  'create_docs',
  'edit_docs',
  'delete_docs',
  'view_compliance',
  'manage_policies',
  'create_policies',
  'edit_policies',
  'delete_policies',
  'acknowledge_policies',
  'assign_policies',

  // Notices, resignations, and logbook.
  'create_notices',
  'approve_notices',
  'manage_notices',
  'submit_resignation',
  'approve_resignations',
  'manage_resignations',
  'logbook_admin',
  'view_logbook',
  'logbook_redact',
  'logbook_delete',
  'logbook_note',
  'logbook_warning',
  'logbook_promotion',
  'logbook_demotion',
  'logbook_termination',
  'rank_users',

  // Sessions.
  ...['shift', 'training', 'event', 'other'].flatMap((type) =>
    ['see', 'assign', 'claim', 'host', 'unscheduled', 'scheduled', 'manage', 'notes', 'cancel'].map(
      (action) => `sessions_${type}_${action}`,
    ),
  ),

  // Quotas.
  'view_quotas',
  'manage_quotas',
  'review_quota_requests',
  'create_quotas',
  'delete_quotas',
  'leaderboard_view',
  'leaderboard_manage',

  // Alliances.
  'represent_alliance',
  'manage_alliances',
  'create_alliances',
  'delete_alliances',
  'edit_alliance_details',
  'add_alliance_notes',
  'edit_alliance_notes',
  'delete_alliance_notes',
  'add_alliance_visits',
  'edit_alliance_visits',
  'delete_alliance_visits',

  // Mail, recommendations, and applications.
  'use_mail',
  'recommend_promotions',
  'manage_recommendations',
  'applications.view',
  'applications.review',
  'applications.manage',

  // Backward-compatible permission identifiers still present on existing roles.
  'create_entitlements',
  'post_on_behalf',
  'delete_docs',
  'edit_docs',
]);

export default withPermissionCheck(handler, 'admin');

export async function handler(req: NextApiRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method not allowed',
    });
  }

  const workspaceId = parseInt(req.query.id as string);
  const roleId = req.query.roleid;

  if (typeof roleId !== 'string' || !roleId) {
    return res.status(400).json({ success: false, error: 'Invalid role ID' });
  }
  if (Number.isNaN(workspaceId)) {
    return res.status(400).json({ success: false, error: 'Invalid workspace ID' });
  }

  if (req.body.name !== undefined && typeof req.body.name !== 'string') {
    return res.status(400).json({ success: false, error: 'Invalid role name' });
  }
  if (req.body.permissions !== undefined) {
    if (
      !Array.isArray(req.body.permissions) ||
      req.body.permissions.some((p: unknown) => typeof p !== 'string')
    ) {
      return res.status(400).json({ success: false, error: 'Invalid permissions' });
    }
    const invalid = req.body.permissions.filter((p: string) => !KNOWN_PERMISSIONS.has(p));
    if (invalid.length > 0) {
      return res
        .status(400)
        .json({ success: false, error: `Unknown permissions: ${invalid.join(', ')}` });
    }
  }
  if (req.body.groupRoles !== undefined) {
    if (
      !Array.isArray(req.body.groupRoles) ||
      req.body.groupRoles.some((r: unknown) => typeof r !== 'string' && typeof r !== 'number')
    ) {
      return res.status(400).json({ success: false, error: 'Invalid groupRoles' });
    }
  }

  const role = await prisma.role.findFirst({
    where: {
      id: roleId,
      workspaceGroupId: workspaceId,
    },
  });

  if (!role) {
    return res.status(404).json({
      success: false,
      error: 'Role not found',
    });
  }

  const groupRoles = req.body.groupRoles || [];

  if (groupRoles.length > 0) {
    const workspace = await fetchworkspace(workspaceId);

    if (!workspace) {
      return res.status(404).json({
        success: false,
        error: 'Workspace not found',
      });
    }

    const robloxRoles = await noblox.getRoles(workspace.groupId);
    const guestRole = robloxRoles.find((r) => r.rank === 0);

    if (
      guestRole &&
      groupRoles
        .map(BigInt)
        .map(String)
        .includes(String(BigInt(guestRole.id)))
    ) {
      return res.status(400).json({
        success: false,
        error: 'Guest rank cannot be assigned to roles',
      });
    }

    const conflictingRoles = await prisma.role.findMany({
      where: {
        workspaceGroupId: workspaceId,
        id: {
          not: roleId,
        },
        groupRoles: {
          hasSome: groupRoles.map((id: string | number) => BigInt(id)),
        },
      },
    });

    if (conflictingRoles.length > 0) {
      return res.status(400).json({
        success: false,
        error: 'Each rank can only be assigned to one role.',
      });
    }
  }

  await prisma.role.updateMany({
    where: {
      id: roleId,
      workspaceGroupId: workspaceId,
    },
    data: {
      name: req.body.name ?? role.name,
      permissions: req.body.permissions ?? role.permissions,
      groupRoles: (req.body.groupRoles ?? role.groupRoles) as any,
      color: req.body.color === undefined ? role.color : req.body.color || null,
    },
  });

  invalidateWorkspacePermissions(workspaceId);

  let after;

  try {
    after = await prisma.role.findFirst({
      where: {
        id: roleId,
        workspaceGroupId: workspaceId,
      },
    });

    await logAudit(
      workspaceId,
      (req as any).auth?.userId || null,
      'settings.roles.update',
      `role:${roleId}`,
      {
        roleName: after?.name || role.name,
        workspaceGroupId: workspaceId,
        before: role,
        after,
      },
    );
  } catch {}

  const roleCacheKey = `workspace:${workspaceId}:roles`;

  await cache.del(roleCacheKey);

  const updatedRoles = await prisma.role.findMany({
    where: {
      workspaceGroupId: workspaceId,
    },
    orderBy: {
      position: 'asc',
    },
  });

  await cache.set(roleCacheKey, updatedRoles, 300);

  return res.status(200).json({
    success: true,
  });
}
