const DEFAULT_API_ORIGIN = 'https://api.parksidestore.cc';

function apiUrl(path: string): string {
  const configured = process.env.PARKSIDE_API_URL || process.env.API_BASE_URL || DEFAULT_API_ORIGIN;
  const base = configured.replace(/\/+$/, '').replace(/\/api$/i, '');
  return base + '/api' + (path.startsWith('/') ? path : '/' + path);
}

export async function backendRequest<T>(
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<T> {
  const secret = process.env.BOT_SECRET;
  if (!secret) throw new Error('Parkside backend authentication is not configured.');

  const response = await fetch(apiUrl(path), {
    method,
    headers: {
      'x-bot-secret': secret,
      accept: 'application/json',
      ...extraHeaders,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
    cache: 'no-store',
  });

  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) {
    const error = new Error(data?.error || `Parkside backend returned HTTP ${response.status}`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  return data;
}
