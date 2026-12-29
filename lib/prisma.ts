import type { PrismaClient } from '@prisma/client';

type PrismaLike = PrismaClient & Record<string, any>;

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

let clientPromise: Promise<PrismaClient> | undefined;

/**
 * Keep Prisma and its PostgreSQL adapter out of the Cloudflare Worker's startup
 * path. The Neon HTTP adapter cannot start the transactions Prisma uses for
 * normal query execution. Use node-postgres through Cloudflare's nodejs_compat
 * socket API instead.
 *
 * maxUses: 1 prevents a PostgreSQL socket opened during one Worker request
 * from being retained and reused by a later request. Neon still handles
 * connection pooling when DATABASE_URL is configured with its pooled endpoint.
 */
async function getPrismaClient(): Promise<PrismaClient> {
  if (globalForPrisma.prisma) return globalForPrisma.prisma;

  clientPromise ??= Promise.all([import('@prisma/client'), import('@prisma/adapter-pg')])
    .then(([{ PrismaClient }, { PrismaPg }]) => {
      const connectionString = process.env.DATABASE_URL;

      if (!connectionString) {
        throw new Error('DATABASE_URL is not configured for the management database.');
      }

      const adapter = new PrismaPg({
        connectionString,
        maxUses: 1,
      });
      const client = new PrismaClient({ adapter });

      globalForPrisma.prisma = client;
      return client;
    })
    .catch((error) => {
      // Allow a later request to retry if a transient initialization error occurs.
      clientPromise = undefined;
      throw error;
    });

  return clientPromise;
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
