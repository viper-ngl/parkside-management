import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

type PrismaLike = PrismaClient & Record<string, any>;

/**
 * Run one Prisma operation with a client owned by that operation.
 *
 * A module-level PrismaClient previously crossed Cloudflare request
 * boundaries. That allowed pending adapter promises to be resumed in a
 * different request context, producing "different request context" errors
 * and hanging unrelated API routes. A short-lived client keeps its pool and
 * all transaction work inside the originating request operation.
 *
 * Interactive transactions remain supported because the complete $transaction
 * call (including its callback) runs before the client closes.
 */
async function withPrismaClient<T>(operation: (client: PrismaClient) => Promise<T>): Promise<T> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured for the management database.');
  }

  // Static imports avoid a module-scoped pending import promise crossing
  // Cloudflare Worker request contexts when isolates are reused.
  const adapter = new PrismaPg({
    connectionString,
    maxUses: 1,
  });
  const client = new PrismaClient({ adapter });

  try {
    return await operation(client);
  } finally {
    await client.$disconnect().catch((error) => {
      console.warn('[Prisma] Failed to close request-scoped database client:', error);
    });
  }
}

function createDelegateProxy(model: string) {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (property === 'then') return undefined;

        return (...args: unknown[]) =>
          withPrismaClient(async (client) => {
            const delegate = Reflect.get(client, model);
            const method = Reflect.get(delegate, property);

            if (typeof method !== 'function') {
              throw new TypeError(
                `Prisma delegate method ${String(property)} is unavailable on ${model}.`,
              );
            }

            return await Reflect.apply(method, delegate, args);
          });
      },
    },
  );
}

export const prisma = new Proxy({} as PrismaLike, {
  get(_target, property) {
    if (typeof property === 'symbol' || property === 'then') return undefined;

    if (property.startsWith('$')) {
      return (...args: unknown[]) =>
        withPrismaClient(async (client) => {
          const member = Reflect.get(client, property, client);
          if (typeof member !== 'function') return member;
          return await Reflect.apply(member, client, args);
        });
    }

    return createDelegateProxy(property);
  },
}) as PrismaClient;

export default prisma;
