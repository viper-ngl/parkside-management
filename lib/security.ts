import * as crypto from 'crypto';

import type { NextApiHandler, NextApiRequest, NextApiResponse } from 'next';

/** Constant-time string comparison for secrets and tokens. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function verifyWorkspace(req: NextApiRequest): boolean {
  const { id: workspaceId } = req.query;
  if (!workspaceId) return true;

  const workspace = Array.isArray(workspaceId) ? workspaceId[0] : workspaceId;

  const pathname = req.url?.split('?')[0] ?? '';
  if (pathname.startsWith('/api/workspace/')) {
    return /^[1-9]\d*$/.test(workspace) && Number.isSafeInteger(Number(workspace));
  }

  return /^[A-Za-z0-9_-]+$/.test(workspace);
}

export function withHandler(
  handler: (req: NextApiRequest, res: NextApiResponse) => any,
): NextApiHandler {
  return async (req: NextApiRequest, res: NextApiResponse) => {
    try {
      if (!verifyWorkspace(req))
        return res.status(400).send({
          success: false,
          error: 'Not valid workspace',
        });

      return await handler(req, res);
    } catch (error) {
      console.error('Handler error:', error);
      if (res.headersSent) return;

      return res.status(500).json({
        success: false,
        error: 'Internal Server Error',
      });
    }
  };
}
