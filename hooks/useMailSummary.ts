import { mailApi } from '@/utils/mailbox/client';
import { mailCacheGet, mailCacheKeys, mailCacheSet, type CachedMailSummary } from '@/utils/mailbox/cache';
import type { MailSummaryState } from '@/utils/mailbox/types';
import { useCallback, useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';

const INITIAL_STATE: MailSummaryState = {
  enabled: false,
  suspended: false,
  address: null,
  mailboxes: [],
  unread: 0,
};

export function useMailSummary() {
  const { data: session } = useSession();
  const userId = session?.user?.id || session?.user?.email || '';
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
    if (!cacheKey) {
      void refresh();
      return () => { active = false; };
    }

    void mailCacheGet<CachedMailSummary>(cacheKey).then((cached) => {
      if (!active) return;
      if (cached) {
        setSummary(cached);
        setLoaded(true);
      }
      void refresh();
    });

    return () => { active = false; };
  }, [cacheKey, refresh]);

  return { ...summary, loaded, refresh };
}
