import type { PrismaClient } from '@prisma/client';

type PrismaLike = PrismaClient & Record<string, any>;

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

let clientPromise: Promise<PrismaClient> | undefined;

async function getPrismaClient(): Promise<PrismaClient> {
  if (globalForPrisma.prisma) return globalForPrisma.prisma;

  clientPromise ??= import('@prisma/client').then(({ PrismaClient }) => {
    const client = new PrismaClient();
    globalForPrisma.prisma = client;
    return client;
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
            return Reflect.apply(method, delegate, args);
          });
      },
    },
  );
}

/**
 * Keep the Prisma client out of the Worker's startup path. The generated
 * client and database engine are loaded only when a database operation runs.
 */
export const prisma = new Proxy({} as PrismaLike, {
  get(_target, property) {
    if (typeof property === 'symbol') return undefined;

    if (property.startsWith('$')) {
      return (...args: unknown[]) =>
        getPrismaClient().then((client) => {
          const member = Reflect.get(client, property, client);
          return typeof member === 'function'
            ? Reflect.apply(member, client, args)
            : member;
        });
    }

    return createDelegateProxy(property);
  },
}) as PrismaClient;
