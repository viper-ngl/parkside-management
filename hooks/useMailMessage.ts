import { getApiErrorMessage } from '@/utils/apiErrorMessage';
import {
  mailCacheGet,
  mailCacheKeys,
  mailCacheSet,
  type CachedMailDetail,
} from '@/utils/mailbox/cache';
import { mailApi } from '@/utils/mailbox/client';
import type { MailDetail } from '@/utils/mailbox/types';
import { useSession } from 'next-auth/react';
import { useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';

export function useMailMessage(id: string | null, email?: string) {
  const [message, setMessage] = useState<MailDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const { data: session } = useSession();
  const userId = (session?.user as { id?: string } | undefined)?.id || session?.user?.email || '';
  const cacheKey = id && email && userId ? mailCacheKeys.message(userId, email, id) : '';

  useEffect(() => {
    if (!id || !email) {
      setMessage(null);
      setLoading(false);
      return;
    }

    let active = true;
    let hasCachedData = false;
    setLoading(true);

    const load = async () => {
      const cached = await mailCacheGet<CachedMailDetail>(cacheKey);
      if (!active) return;
      if (cached) {
        hasCachedData = true;
        setMessage(cached);
        setLoading(false);
      }

      try {
        const detail = await mailApi.get(id, email);
        if (!active) return;
        setMessage(detail);
        void mailCacheSet(cacheKey, detail);
      } catch (error) {
        if (active && !hasCachedData)
          toast.error(getApiErrorMessage(error, 'Failed to open message'));
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [id, email, cacheKey]);

  return { message, loading };
}
