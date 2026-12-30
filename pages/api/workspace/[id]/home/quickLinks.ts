import PackageInfo from '@/package.json';
import cache from '@/utils/cache';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiRequest, NextApiResponse } from 'next';

type Data = { success: boolean; error?: string; warning?: string; experiences?: any[] };
interface GroupExperience {
  id: number;
  name: string;
  description: string;
}
interface ExperiencesResponse {
  data: GroupExperience[];
}

export default withPermissionCheck(handler);

export async function handler(req: NextApiRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'GET')
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const id = typeof rawId === 'string' && /^\d+$/.test(rawId) ? Number(rawId) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0)
    return res.status(400).json({ success: false, error: 'Invalid group ID' });

  try {
    const experiences = await cache.swr(
      `workspace:${id}:quick-links:experiences`,
      async () => {
        const response = await fetch(
          `https://games.roblox.com/v2/groups/${id}/gamesV2?accessFilter=2&limit=25&sortOrder=Asc`,
          {
            headers: {
              'User-Agent': `${PackageInfo.name}/${PackageInfo.version}`,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(5000),
          },
        );
        if (!response.ok)
          throw new Error(`Roblox experiences API returned HTTP ${response.status}`);
        const payload = (await response.json()) as ExperiencesResponse;
        const games = Array.isArray(payload.data) ? payload.data : [];
        if (!games.length) return [];

        const ids = games
          .map((experience) => experience.id)
          .filter((value) => Number.isSafeInteger(value) && value > 0);
        let thumbnails = new Map<number, string>();
        if (ids.length) {
          try {
            const thumbUrl = new URL('https://thumbnails.roblox.com/v1/games/multiget/thumbnails');
            thumbUrl.searchParams.set('universeIds', ids.join(','));
            thumbUrl.searchParams.set('countPerUniverse', '1');
            thumbUrl.searchParams.set('defaults', 'true');
            thumbUrl.searchParams.set('size', '768x432');
            thumbUrl.searchParams.set('format', 'Png');
            thumbUrl.searchParams.set('isCircular', 'false');
            const thumbResponse = await fetch(thumbUrl, {
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(5000),
            });
            if (thumbResponse.ok) {
              const thumbPayload = (await thumbResponse.json()) as {
                data?: Array<{ universeId: number; thumbnails?: Array<{ imageUrl?: string }> }>;
              };
              thumbnails = new Map(
                (thumbPayload.data ?? []).map((entry) => [
                  entry.universeId,
                  entry.thumbnails?.[0]?.imageUrl ?? '',
                ]),
              );
            } else {
              console.warn('[QuickLinks] Roblox thumbnails returned', thumbResponse.status);
            }
          } catch (error) {
            console.warn(
              '[QuickLinks] Thumbnail lookup failed; returning experiences without thumbnails',
              error,
            );
          }
        }

        return games.map((experience) => ({
          ...experience,
          thumbnailUrl: thumbnails.get(experience.id) || null,
        }));
      },
      { freshFor: 300, staleFor: 3600 },
    );

    return res.status(200).json({ success: true, experiences });
  } catch (error: any) {
    console.error('[QuickLinks] Failed to load group experiences', {
      groupId: id,
      message: error?.message,
    });
    return res
      .status(502)
      .json({ success: false, error: 'Roblox experiences are temporarily unavailable.' });
  }
}
