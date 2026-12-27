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

  const id = req.query.id;
  if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || Number(id) <= 0) {
    return res.status(400).end('Invalid userId');
  }

  const requested = req.query.res;
  const size =
    typeof requested === 'string' && /^\d{1,4}$/.test(requested)
      ? `${requested}x${requested}`
      : '180x180';

  if (!ALLOWED_SIZES.has(size)) {
    return res.status(400).end('Invalid avatar resolution');
  }

  try {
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
        .status(502)
        .setHeader('Cache-Control', 'no-store')
        .end('Avatar provider unavailable');
    }

    const payload = (await response.json()) as {
      data?: Array<{ state?: string; imageUrl?: string }>;
    };
    const image = payload.data?.[0];

    if (!image?.imageUrl || image.state !== 'Completed') {
      return res
        .status(404)
        .setHeader('Cache-Control', 'public, max-age=30')
        .end('Avatar not ready');
    }

    // Only redirect to Roblox's official image CDN; never accept a caller URL.
    const imageUrl = new URL(image.imageUrl);
    if (imageUrl.protocol !== 'https:' || !/(^|\.)rbxcdn\.com$/i.test(imageUrl.hostname)) {
      console.error('[Avatar] Roblox returned an unexpected image host for user', id);
      return res.status(502).end('Invalid avatar image host');
    }

    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.setHeader('Vary', 'Accept');
    return res.redirect(302, imageUrl.toString());
  } catch (error) {
    console.error('[Avatar] Thumbnail lookup failed for user', id, error);
    return res.status(502).setHeader('Cache-Control', 'no-store').end('Avatar lookup failed');
  }
}
