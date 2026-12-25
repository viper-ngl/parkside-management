import cache from '@/utils/cache';
import { getClientIp } from '@/utils/clientIp';
import type { NextApiRequest, NextApiResponse } from 'next';

export { getClientIp };

export async function checkRateLimit(
  req: NextApiRequest,
  action: string,
  max: number,
  windowMs: number,
): Promise<boolean> {
  const key = `ratelimit:${action}:${getClientIp(req)}`;
  const count = await cache.increment(key, Math.ceil(windowMs / 1000));

  // increment() returns 0 when the provider fails; never treat that as an allowed attempt.
  return count > 0 && count <= max;
}

export function sendRateLimitExceeded(res: NextApiResponse): void {
  res.setHeader('Retry-After', '60');
  res.status(429).json({ success: false, error: 'Too many requests. Please try again later.' });
}
