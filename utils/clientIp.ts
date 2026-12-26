import type { NextApiRequest } from 'next';

export function getClientIp(req: NextApiRequest): string {
  // Cloudflare overwrites this header at the edge for requests proxied through it.
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim();
  }

  // Only trust alternate proxy headers when the operator explicitly configures one.
  const trustedHeader = process.env.TRUST_PROXY_IP_HEADER?.toLowerCase();
  if (trustedHeader) {
    const value = req.headers[trustedHeader];
    if (typeof value === 'string' && value.trim()) {
      return value.split(',')[0].trim();
    }
  }

  return req.socket?.remoteAddress || 'unknown';
}
