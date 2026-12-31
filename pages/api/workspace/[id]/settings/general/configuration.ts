import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import { getConfigs } from '@/utils/configEngine';
import prisma from '@/utils/database';
import type { NextApiRequest, NextApiResponse } from 'next';

type Data = {
  success: boolean;
  error?: string;
  value?: any;
};

/* provide configuration for sidebar:
	- guides
	- ally
	- sessions
	- notices
	- leaderboard
	- policies
*/

async function handler(req: AuthenticatedRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  if (!req.auth.userId) return res.status(401).json({ success: false, error: 'Not logged in' });

  const workspaceGroupId = Number.parseInt(req.query.id as string, 10);
  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid workspace id' });
  }

  const membership = await prisma.workspaceMember.findUnique({
    where: {
      workspaceGroupId_userId: {
        workspaceGroupId,
        userId: req.auth.userId,
      },
    },
    select: { userId: true },
  });

  if (!membership) {
    return res.status(403).json({ success: false, error: 'Not a member of this workspace' });
  }

  const keys = [
    'guides',
    'allies',
    'sessions',
    'notices',
    'resignations',
    'leaderboard',
    'policies',
    'recommendations',
    'applications',
  ];
  const configuration = await getConfigs(keys, workspaceGroupId);
  return res.status(200).json({
    success: true,
    value: configuration,
  });
}

export default withAuth(handler);
