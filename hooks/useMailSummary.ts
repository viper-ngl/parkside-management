import {
  mailCacheGet,
  mailCacheKeys,
  mailCacheSet,
  type CachedMailSummary,
} from '@/utils/mailbox/cache';
import { mailApi } from '@/utils/mailbox/client';
import type { MailSummaryState } from '@/utils/mailbox/types';
import { useSession } from 'next-auth/react';
import { useCallback, useEffect, useState } from 'react';

const INITIAL_STATE: MailSummaryState = {
  enabled: false,
  suspended: false,
  address: null,
  mailboxes: [],
  unread: 0,
};

export function useMailSummary() {
  const { data: session } = useSession();
  const userId = (session?.user as { id?: string } | undefined)?.id || session?.user?.email || '';
  const cacheKey = userId ? mailCacheKeys.summary(userId) : '';
  const [summary, setSummary] = useState(INITIAL_STATE);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const fresh = await mailApi.summary();
      setSummary(fresh);
      if (cacheKey) void mailCacheSet(cacheKey, fresh);
    } catch (error) {
      console.error('[MAIL] Failed to load mailbox summary:', error);
    } finally {
      setLoaded(true);
    }
  }, [cacheKey]);

  useEffect(() => {
    let active = true;
    let receivedFresh = false;

    if (cacheKey) {
      void mailCacheGet<CachedMailSummary>(cacheKey).then((cached) => {
        if (active && !receivedFresh && cached) {
          setSummary(cached);
          setLoaded(true);
        }
      });
    }

    // Start the network request immediately; IndexedDB hydration must never
    // delay the refresh that keeps the mailbox current.
    void mailApi
      .summary()
      .then((fresh) => {
        if (!active) return;
        receivedFresh = true;
        setSummary(fresh);
        if (cacheKey) void mailCacheSet(cacheKey, fresh);
      })
      .catch((error) => {
        console.error('[MAIL] Failed to load mailbox summary:', error);
      })
      .finally(() => {
        if (active) setLoaded(true);
      });

    return () => {
      active = false;
    };
  }, [cacheKey]);

  return { ...summary, loaded, refresh };
}
