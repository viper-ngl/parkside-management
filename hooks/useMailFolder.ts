import { getApiErrorMessage } from '@/utils/apiErrorMessage';
import {
  mailCacheGet,
  mailCacheKeys,
  mailCacheSet,
  type CachedMailFolder,
} from '@/utils/mailbox/cache';
import { mailApi } from '@/utils/mailbox/client';
import type { MailFolder, MailSummary } from '@/utils/mailbox/types';
import { useSession } from 'next-auth/react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';

export function useMailFolder(folder: MailFolder, enabled: boolean, email?: string) {
  const [messages, setMessages] = useState<MailSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const { data: session } = useSession();
  const userId = (session?.user as { id?: string } | undefined)?.id || session?.user?.email || '';
  const cacheKey = email && userId ? mailCacheKeys.folder(userId, email, folder) : '';

  useEffect(() => {
    if (!enabled || !email) {
      setMessages([]);
      setNextCursor(null);
      setLoading(false);
      return;
    }

    let active = true;
    let hasCachedData = false;
    setLoading(true);

    const load = async () => {
      const cached = await mailCacheGet<CachedMailFolder>(cacheKey);
      if (!active) return;
      if (cached) {
        hasCachedData = true;
        setMessages(cached.messages);
        setNextCursor(cached.nextCursor);
        setLoading(false);
      }

      try {
        const page = await mailApi.list(folder, undefined, email);
        if (!active) return;
        setMessages(page.messages);
        setNextCursor(page.nextCursor);
        void mailCacheSet(cacheKey, page);
      } catch (error) {
        if (active && !hasCachedData) toast.error(getApiErrorMessage(error, 'Failed to load mail'));
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [folder, enabled, email, reloadToken, cacheKey]);

  const reload = useCallback(() => setReloadToken((token) => token + 1), []);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore || !email) return;
    setLoadingMore(true);
    try {
      const page = await mailApi.list(folder, nextCursor, email);
      setMessages((current) => {
        const merged = [...current, ...page.messages];
        void mailCacheSet(cacheKey, { messages: merged, nextCursor: page.nextCursor });
        return merged;
      });
      setNextCursor(page.nextCursor);
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to load more mail'));
    } finally {
      setLoadingMore(false);
    }
  }, [folder, nextCursor, loadingMore, email, cacheKey]);

  const patchMessage = useCallback(
    (id: string, patch: Partial<MailSummary>) => {
      setMessages((current) => {
        const updated = current.map((message) =>
          message.id === id ? { ...message, ...patch } : message,
        );
        if (cacheKey) void mailCacheSet(cacheKey, { messages: updated, nextCursor });
        return updated;
      });
    },
    [cacheKey, nextCursor],
  );

  const removeMessage = useCallback(
    (id: string) => {
      setMessages((current) => {
        const updated = current.filter((message) => message.id !== id);
        if (cacheKey) void mailCacheSet(cacheKey, { messages: updated, nextCursor });
        return updated;
      });
    },
    [cacheKey, nextCursor],
  );

  return {
    messages,
    loading,
    loadingMore,
    hasMore: nextCursor !== null,
    reload,
    loadMore,
    patchMessage,
    removeMessage,
  };
}
