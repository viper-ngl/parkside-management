import { AuthenticatedRequest } from '@/lib/withAuth';
import prisma from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
// Next.js API route support: https://nextjs.org/docs/api-routes/introduction
import type { NextApiResponse } from 'next';
type Data = {
  success: boolean;
  error?: string;
  ally?: any;
};

export default withPermissionCheck(handler, 'assign_alliance_representatives');

export async function handler(req: AuthenticatedRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'PATCH')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  if (!req.auth.userId) return res.status(401).json({ success: false, error: 'Not logged in' });
  if (!req.query.aid) return res.status(400).json({ success: false, error: 'Missing ally id' });
  if (typeof req.query.aid !== 'string')
    return res.status(400).json({ success: false, error: 'Invalid ally id' });
  const { reps } = req.body ?? {};
  if (!Array.isArray(reps) || reps.length < 1)
    return res.status(400).json({ success: false, error: 'Select at least one representative' });
  const representativeIds = [...new Set(reps.map((value: unknown) => String(value)))];
  if (representativeIds.some((value: string) => !/^\\d+$/.test(value) || BigInt(value) <= 0n))
    return res
      .status(400)
      .json({ success: false, error: 'One or more representatives are invalid' });
  const aid = req.query.aid;
  const workspaceId = Number.parseInt(req.query.id as string, 10);
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0)
    return res.status(400).json({ success: false, error: 'Invalid workspace ID' });

  try {
    const ally = await prisma.ally.findFirst({
      where: { id: String(aid), workspaceGroupId: workspaceId },
      select: { id: true },
    });
    if (!ally) return res.status(404).json({ success: false, error: 'Alliance not found' });

    const eligible = await prisma.user.findMany({
      where: {
        userid: { in: representativeIds.map((userId: string) => BigInt(userId)) },
        roles: {
          some: {
            workspaceGroupId: workspaceId,
            permissions: { has: 'represent_alliance' },
          },
        },
      },
      select: { userid: true },
    });
    if (eligible.length !== representativeIds.length)
      return res.status(400).json({
        success: false,
        error:
          'Every representative must have the represent alliance permission in this workspace.',
      });

    await prisma.ally.update({
      where: { id: ally.id },
      data: {
        reps: {
          set: representativeIds.map((userId: string) => ({ userid: BigInt(userId) })),
        },
      },
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ success: false, error: 'Something went wrong' });
  }
}
