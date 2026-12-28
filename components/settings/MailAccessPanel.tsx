'use client';

import { IconLoader2, IconPlus, IconTrash } from '@tabler/icons-react';
import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { toast } from 'react-hot-toast';

type Grant = {
  discordId: string;
  email: string;
  suspended: boolean;
  username?: string;
  avatarUrl?: string;
};

export default function MailAccessPanel() {
  const [grants, setGrants] = useState<Grant[]>([]);
  const [discordId, setDiscordId] = useState('');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await axios.get('/api/admin/mail-access');
      setGrants(Array.isArray(data.grants) ? data.grants : []);
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not load mail access');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await axios.post('/api/admin/mail-access', {
        discordId: discordId.trim(),
        email: email.trim().toLowerCase(),
      });
      toast.success('Mailbox access granted');
      setDiscordId('');
      setEmail('');
      await load();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not grant mailbox access');
    } finally {
      setSaving(false);
    }
  };
  const remove = async (grant: Grant) => {
    setSaving(true);
    try {
      await axios.delete('/api/admin/mail-access', { data: grant });
      setGrants((current) =>
        current.filter(
          (item) => !(item.discordId === grant.discordId && item.email === grant.email),
        ),
      );
      toast.success('Mailbox access removed');
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not remove mailbox access');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className='space-y-6'>
      <div>
        <h3 className='text-sm font-semibold text-zinc-900 dark:text-white'>
          Grant mailbox access
        </h3>
        <p className='mt-1 text-sm text-zinc-500 dark:text-zinc-400'>
          Give a Discord account access to an existing Parkside email address. A user can have
          access to multiple addresses, and an address can be shared with multiple users.
        </p>
      </div>
      <form
        onSubmit={add}
        className='grid gap-3 rounded-xl border border-zinc-200 p-4 dark:border-white/10 sm:grid-cols-[1fr_1fr_auto]'
      >
        <label className='space-y-1 text-xs font-medium text-zinc-500'>
          Discord user ID
          <input
            required
            inputMode='numeric'
            pattern='[0-9]{17,20}'
            value={discordId}
            onChange={(event) => setDiscordId(event.target.value)}
            placeholder='Discord ID'
            className='w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2 text-sm text-zinc-900 outline-none focus:border-primary dark:border-white/10 dark:text-white'
          />
        </label>
        <label className='space-y-1 text-xs font-medium text-zinc-500'>
          Mailbox email
          <input
            required
            type='email'
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder='team@parksidestore.cc'
            className='w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2 text-sm text-zinc-900 outline-none focus:border-primary dark:border-white/10 dark:text-white'
          />
        </label>
        <button
          disabled={saving}
          className='mt-auto inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50'
        >
          {saving ? (
            <IconLoader2 className='h-4 w-4 animate-spin' />
          ) : (
            <IconPlus className='h-4 w-4' />
          )}{' '}
          Grant access
        </button>
      </form>
      <div className='overflow-hidden rounded-xl border border-zinc-200 dark:border-white/10'>
        <div className='border-b border-zinc-200 px-4 py-3 text-sm font-semibold text-zinc-900 dark:border-white/10 dark:text-white'>
          Access grants
        </div>
        {loading ? (
          <div className='flex justify-center p-8'>
            <IconLoader2 className='h-5 w-5 animate-spin text-zinc-400' />
          </div>
        ) : grants.length === 0 ? (
          <p className='p-6 text-center text-sm text-zinc-500'>
            No additional access grants have been created.
          </p>
        ) : (
          <ul className='divide-y divide-zinc-100 dark:divide-white/5'>
            {grants.map((grant) => (
              <li
                key={grant.discordId + ':' + grant.email}
                className='flex items-center gap-3 px-4 py-3'
              >
                <div className='h-9 w-9 shrink-0 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700'>
                  <img
                    src={
                      grant.avatarUrl ||
                      `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(grant.discordId) >> 22n) % 6n)}.png`
                    }
                    alt=''
                    className='h-full w-full object-cover'
                  />
                </div>
                <div className='min-w-0 flex-1'>
                  <p className='truncate text-sm font-medium text-zinc-900 dark:text-white'>
                    {grant.username || grant.discordId}
                  </p>
                  <p className='truncate text-xs text-zinc-500'>
                    {grant.email} · Discord ID: {grant.discordId}
                    {grant.suspended ? ' · Suspended' : ''}
                  </p>
                </div>
                <button
                  type='button'
                  disabled={saving}
                  onClick={() => void remove(grant)}
                  className='inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400'
                >
                  <IconTrash className='h-4 w-4' /> Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
