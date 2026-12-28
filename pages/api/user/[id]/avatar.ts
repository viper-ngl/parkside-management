import prisma from '@/utils/database';
import type { NextApiRequest, NextApiResponse } from 'next';

const ALLOWED_SIZES = new Set([
  '48x48',
  '50x50',
  '60x60',
  '75x75',
  '100x100',
  '110x110',
  '150x150',
  '180x180',
  '250x250',
  '352x352',
  '420x420',
  '720x720',
]);

// Cloudflare Workers do not provide a writable local filesystem, and native
// image libraries such as sharp are not a reliable Worker runtime dependency.
// Resolve the Roblox thumbnail URL and redirect the browser to Roblox's CDN.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end('Method not allowed');
  }

  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  if (typeof rawId !== 'string' || !/^\d{1,20}$/.test(rawId) || /^0+$/.test(rawId)) {
    return res.status(400).end('Invalid userId');
  }
  const id = rawId;

  const requested = typeof req.query.res === 'string' ? req.query.res.trim() : '';
  const sizeMatch = requested.match(/^(\d{1,4})(?:x\1)?$/);
  const candidateSize = sizeMatch ? `${sizeMatch[1]}x${sizeMatch[1]}` : '180x180';
  const size = ALLOWED_SIZES.has(candidateSize) ? candidateSize : '180x180';

  try {
    // Reuse the thumbnail already stored by the member sync before calling Roblox.
    // This avoids turning every avatar render into a live dependency on the thumbnails API.
    const stored = await prisma.user
      .findUnique({
        where: { userid: BigInt(id) },
        select: { picture: true },
      })
      .catch((error) => {
        console.warn('[Avatar] Could not read stored thumbnail', { id, message: error?.message });
        return null;
      });
    if (stored?.picture) {
      try {
        const cachedUrl = new URL(stored.picture);
        if (cachedUrl.protocol === 'https:' && /(^|\\.)rbxcdn\\.com$/i.test(cachedUrl.hostname)) {
          res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
          return res.redirect(302, cachedUrl.toString());
        }
      } catch {
        // Ignore invalid cached URLs and resolve a fresh official thumbnail below.
      }
    }

    const endpoint = new URL('https://thumbnails.roblox.com/v1/users/avatar-headshot');
    endpoint.searchParams.set('userIds', id);
    endpoint.searchParams.set('size', size);
    endpoint.searchParams.set('format', 'Png');
    endpoint.searchParams.set('isCircular', 'false');

    const response = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      console.error('[Avatar] Roblox thumbnails returned', response.status, 'for user', id);
      return res
        .status(response.status === 404 ? 404 : 503)
        .setHeader('Cache-Control', 'public, max-age=30')
        .end('Avatar temporarily unavailable');
    }

    const payload = (await response.json()) as {
      data?: Array<{ state?: string; imageUrl?: string }>;
    };
    const image = payload.data?.[0];

    if (!image?.imageUrl || image.state !== 'Completed') {
      res.setHeader('Cache-Control', 'public, max-age=30');
      return res.redirect(302, '/favicon.png');
    }

    // Only redirect to Roblox's official image CDN; never accept a caller URL.
    const imageUrl = new URL(image.imageUrl);
    if (imageUrl.protocol !== 'https:' || !/(^|\.)rbxcdn\.com$/i.test(imageUrl.hostname)) {
      console.error('[Avatar] Roblox returned an unexpected image host for user', id);
      res.setHeader('Cache-Control', 'public, max-age=30');
      return res.redirect(302, '/favicon.png');
    }

    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.setHeader('Vary', 'Accept');
    return res.redirect(302, imageUrl.toString());
  } catch (error) {
    console.error('[Avatar] Thumbnail lookup failed for user', id, error);
    return res
      .status(503)
      .setHeader('Cache-Control', 'public, max-age=30')
      .end('Avatar lookup temporarily unavailable');
  }
}
