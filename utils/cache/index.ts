import { MemoryCache } from './memory';
import type { CacheProvider } from './memory';
import redis from './redis';

const memory = new MemoryCache();
const provider: CacheProvider = redis ?? memory;

export const providerName = redis ? 'redis' : 'memory';

interface SWREntry<T> {
  value: T;
  staleAt: number;
  expiresAt: number;
}

export interface SWROptions {
  freshFor: number;
  staleFor: number;
}

export async function get<T>(key: string): Promise<T | null> {
  try {
    return await provider.get<T>(key);
  } catch {
    return null;
  }
}

export async function set(key: string, value: unknown, ttl = 300): Promise<void> {
  try {
    await provider.set(key, value, ttl);
  } catch {
    // Cache failures must not break requests.
  }
}

export async function del(key: string): Promise<void> {
  try {
    await provider.del(key);
  } catch {
    // Cache failures must not break requests.
  }
}

export async function has(key: string): Promise<boolean> {
  try {
    return await provider.has(key);
  } catch {
    return false;
  }
}

export async function setStrict(key: string, value: unknown, ttl = 300): Promise<void> {
  await provider.setStrict(key, value, ttl);
}

export async function delStrict(key: string): Promise<void> {
  await provider.delStrict(key);
}

export async function hasStrict(key: string): Promise<boolean> {
  return provider.hasStrict(key);
}

export async function increment(key: string, ttl = 60): Promise<number> {
  try {
    return await provider.increment(key, ttl);
  } catch {
    return 0;
  }
}

export async function clear(): Promise<void> {
  try {
    await provider.clear();
  } catch {
    // Cache failures must not break startup or requests.
  }
}

/**
 * Stale-while-revalidate cache.
 *
 * Do not retain loader promises in module-level maps. Cloudflare Workers reuse
 * isolates across requests and promises created in one request context cannot
 * safely be awaited from another request context. Cache values are shared;
 * request-scoped work is not.
 */
export async function swr<T>(
  key: string,
  loader: () => Promise<T>,
  options: SWROptions,
): Promise<T> {
  const now = Date.now();
  const cached = await get<SWREntry<T>>(key);

  if (cached && now < cached.staleAt) {
    return cached.value;
  }

  if (cached && now < cached.expiresAt) {
    // Refresh in the background without storing a cross-request promise.
    void refresh(key, loader, options);
    return cached.value;
  }

  const value = await loader();
  await store(key, value, options);
  return value;
}

async function store<T>(key: string, value: T, options: SWROptions): Promise<void> {
  const now = Date.now();
  const freshFor = Math.max(0, options.freshFor);
  const staleFor = Math.max(freshFor, options.staleFor);

  await set(
    key,
    {
      value,
      staleAt: now + freshFor * 1000,
      expiresAt: now + staleFor * 1000,
    } satisfies SWREntry<T>,
    Math.max(1, staleFor),
  );
}

async function refresh<T>(
  key: string,
  loader: () => Promise<T>,
  options: SWROptions,
): Promise<void> {
  try {
    const value = await loader();
    await store(key, value, options);
  } catch (error) {
    console.error('[Cache] Background refresh failed for key %s:', key, error);
  }
}

const cache = {
  get,
  set,
  del,
  has,
  setStrict,
  delStrict,
  hasStrict,
  increment,
  clear,
  swr,
};

export default cache;
