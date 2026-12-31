import { AuthenticatedRequest, withAuth } from '@/lib/withAuth';
import { getConfigs } from '@/utils/configEngine';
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
  const configuration = await getConfigs(keys, parseInt(req.query.id as string));
  return res.status(200).json({
    success: true,
    value: configuration,
  });
}

export default withAuth(handler);
