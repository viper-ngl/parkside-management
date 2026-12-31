import type { MailDetail, MailFolder, MailSummary, MailSummaryState } from './types';

type CacheValue = unknown;
type CacheRecord = { key: string; value: CacheValue; savedAt: number };

const DB_NAME = 'parkside-mail-cache';
const STORE_NAME = 'records';
const DB_VERSION = 1;
const memory = new Map<string, CacheRecord>();
let database: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!database) {
    database = new Promise((resolve) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME))
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
  }
  return database;
}

export function mailCachePeek<T>(key: string): T | null {
  return (memory.get(key)?.value as T | undefined) ?? null;
}

export async function mailCacheGet<T>(key: string): Promise<T | null> {
  const hot = mailCachePeek<T>(key);
  if (hot !== null) return hot;
  const db = await openDatabase();
  if (!db) return null;
  return new Promise((resolve) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
    request.onsuccess = () => {
      const record = request.result as CacheRecord | undefined;
      if (record) {
        memory.set(key, record);
        resolve(record.value as T);
      } else resolve(null);
    };
    request.onerror = () => resolve(null);
  });
}

export async function mailCacheSet<T>(key: string, value: T): Promise<void> {
  const record: CacheRecord = { key, value, savedAt: Date.now() };
  memory.set(key, record);
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}

export const mailCacheKeys = {
  summary: (userId: string) => `summary:${userId}`,
  folder: (userId: string, email: string, folder: MailFolder) =>
    `folder:${userId}:${email.toLowerCase()}:${folder}`,
  message: (userId: string, email: string, id: string) =>
    `message:${userId}:${email.toLowerCase()}:${id}`,
};

export type CachedMailFolder = { messages: MailSummary[]; nextCursor: string | null };
export type CachedMailSummary = MailSummaryState;
export type CachedMailDetail = MailDetail;
