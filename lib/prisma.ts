import type { PrismaClient } from '@prisma/client';

type PrismaLike = PrismaClient & Record<string, any>;

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

/**
 * Keep Prisma and its Neon adapter out of the Cloudflare Worker's startup
 * path. Both packages are loaded only when the first database operation runs.
 */
async function getPrismaClient(): Promise<PrismaClient> {
  if (globalForPrisma.prisma) return globalForPrisma.prisma;

  // Do not cache an in-flight initialization Promise at module scope. Cloudflare
  // can reuse an isolate across requests, and awaiting a Promise created by a
  // different request context can cancel the continuation and hang the request.
  // Cache only the fully initialized client; each concurrent first request
  // performs its own short initialization and then reuses the stored client.
  const [{ PrismaClient }, { PrismaNeonHttp }] = await Promise.all([
    import('@prisma/client'),
    import('@prisma/adapter-neon'),
  ]);

  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured for the management database.');
  }

  const adapter = new PrismaNeonHttp(connectionString, {});
  const client = new PrismaClient({ adapter });

  globalForPrisma.prisma = client;
  return client;
}

function createDelegateProxy(model: string) {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (property === 'then') return undefined;

        return (...args: unknown[]) =>
          getPrismaClient().then((client) => {
            const delegate = Reflect.get(client, model);
            const method = Reflect.get(delegate, property);

            if (typeof method !== 'function') {
              throw new TypeError(
                `Prisma delegate method ${String(property)} is unavailable on ${model}.`,
              );
            }

            return Reflect.apply(method, delegate, args);
          });
      },
    },
  );
}

export const prisma = new Proxy({} as PrismaLike, {
  get(_target, property) {
    if (typeof property === 'symbol') return undefined;

    if (property === 'then') return undefined;

    if (property.startsWith('$')) {
      return (...args: unknown[]) =>
        getPrismaClient().then((client) => {
          const member = Reflect.get(client, property, client);
          return typeof member === 'function' ? Reflect.apply(member, client, args) : member;
        });
    }

    return createDelegateProxy(property);
  },
}) as PrismaClient;
