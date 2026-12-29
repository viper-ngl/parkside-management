import crypto from 'crypto';

import prisma from '@/utils/database';
import type { NextApiRequest, NextApiResponse } from 'next';

function hashToken(token: string): string {
  // Remove DONOTSHARE_ prefix before hashing if present
  const cleanToken = token.replace(/^DONOTSHARE_/i, '');
  return crypto.createHash('sha256').update(cleanToken).digest('hex');
}

function validateTokenFormat(token: string): boolean {
  // Validate token starts with DONOTSHARE_ followed by 64 hex characters
  return /^DONOTSHARE_[a-f0-9]{64}$/i.test(token);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const token = req.headers.authorization?.replace('Bearer ', '');

  if (!token) {
    return res.status(401).json({
      error: 'No token',
    });
  }

  if (!validateTokenFormat(token)) {
    return res.status(401).json({
      error: 'Invalid token format',
    });
  }

  const hashedToken = hashToken(token);

  let session;
  try {
    session = await prisma.authSession.findUnique({
      where: {
        token: hashedToken,
      },
    });
  } catch (error) {
    const dbError = error as {
      name?: string;
      message?: string;
      code?: string;
      meta?: unknown;
      clientVersion?: string;
      stack?: string;
    };
    console.error('[Session Validate] Database lookup failed:', {
      name: dbError?.name ?? 'UnknownError',
      message: dbError?.message ?? String(error),
      code: dbError?.code ?? null,
      meta: dbError?.meta ?? null,
      clientVersion: dbError?.clientVersion ?? null,
      stack: dbError?.stack ?? null,
    });
    return res.status(500).json({ error: 'Session validation failed' });
  }

  if (!session) {
    return res.status(401).json({
      error: 'Invalid session',
    });
  }

  if (session.expiresAt < new Date()) {
    await prisma.authSession
      .delete({
        where: {
          token: hashedToken,
        },
      })
      .catch(() => null);

    return res.status(401).json({
      error: 'Expired session',
    });
  }

  return res.status(200).json({
    userId: session.userId.toString(),
  });
}
