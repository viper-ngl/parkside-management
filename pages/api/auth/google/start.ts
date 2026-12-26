import prisma from '@/utils/database';
import { createOAuthState } from '@/utils/oauth';
import { getCanonicalOrigin, redirectToCanonicalOrigin } from '@/utils/origin';
import { getSessionByToken } from '@/utils/session';
import * as cookie from 'cookie';
import type { NextApiRequest, NextApiResponse } from 'next';

function getRedirectUri(): string | null {
  const origin = getCanonicalOrigin();
  return origin ? \`\${origin}/api/auth/google/callback\` : null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (redirectToCanonicalOrigin(req, res, '/api/auth/google/start')) return;

  const isLink = req.query.link === '1';
  let linkUserId: bigint | null = null;

  if (isLink) {
    const sessionToken = cookie.parse(req.headers.cookie || '').session_token;
    if (!sessionToken) {
      return res.redirect('/settings?tab=connections&error=auth_required');
    }

    const session = await getSessionByToken(sessionToken);
    if (!session) {
      return res.redirect('/settings?tab=connections&error=auth_required');
    }

    linkUserId = session.userId;
  }

  let clientId: string | undefined = process.env.GOOGLE_APP_ID;
  let secret: string | undefined = process.env.GOOGLE_SECRET;
  if (!clientId) {
    try {
      const configs = await prisma.instanceConfig.findMany({
        where: {
          key: { in: ['google_id'] },
        },
      });
      const configMap = configs.reduce(
        (acc, config) => {
          acc[config.key] = typeof config.value === 'string' ? config.value.trim() : config.value;
          return acc;
        },
        {} as Record<string, any>,
      );
      clientId = clientId || configMap.google_id;
    } catch (error) {
      console.error('Failed to fetch OAuth config from database:', error);
    }
  }
  if (!secret) {
    try {
      const configs = await prisma.instanceConfig.findMany({
        where: {
          key: { in: ['google_secret'] },
        },
      });
      const configMap = configs.reduce(
        (acc, config) => {
          acc[config.key] = typeof config.value === 'string' ? config.value.trim() : config.value;
          return acc;
        },
        {} as Record<string, any>,
      );
      secret = secret || configMap.google_secret;
    } catch (error) {
      console.error('Failed to fetch OAuth config from database:', error);
    }
  }

  if (!clientId || !secret) {
    console.error('Missing Google OAuth configuration');
    return res.status(500).json({ error: 'OAuth configuration error' });
  }

  const redirectUri = getRedirectUri();
  if (!redirectUri) {
    console.error('Missing configured base URL for Google OAuth callback');
    return res.status(500).json({ error: 'OAuth configuration error' });
  }

  const state = await createOAuthState(
    req,
    res,
    'google',
    isLink ? (linkUserId ?? undefined) : undefined,
  );

  // Construct the authorization URL directly. Importing googleapis here pulls
  // every Google API discovery client into the server bundle, although this
  // route only needs the standard OAuth authorization endpoint.
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'email openid profile',
    access_type: 'online',
    include_granted_scopes: 'true',
    state,
  }).toString();

  return res.redirect(authUrl.toString());
}
