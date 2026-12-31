'use client';

import { IconLoader2, IconRefresh, IconSearch, IconTrash, IconUserPlus } from '@tabler/icons-react';
import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';

type Grant = {
  discordId: string;
  email: string;
  username: string;
  groupRole?: string | null;
  avatarUrl?: string | null;
  robloxId?: string | null;
  rankId?: string | null;
};
type Person = {
  discordId: string;
  discordUsername: string;
  username: string;
  robloxId: string | null;
  picture: string;
  rankId: string | null;
};
type Mailbox = { address: string | null };

export default function MailAccessPanel() {
  const [grants, setGrants] = useState<Grant[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [mailboxes, setMailboxes] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [email, setEmail] = useState('');
  const [department, setDepartment] = useState('');
  const [primaryEmail, setPrimaryEmail] = useState('');
  const [primaryPerson, setPrimaryPerson] = useState('');
  const [assignmentMode, setAssignmentMode] = useState<'existing' | 'create'>('existing');
  const [newMailboxName, setNewMailboxName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [migrating, setMigrating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [accessResult, mailboxResult] = await Promise.allSettled([
      axios.get('/api/admin/mail-access'),
      axios.get('/api/admin/mailboxes', { params: { available: 1 } }),
    ]);

    // These datasets are independent. Keep whichever request succeeds instead of
    // discarding both when one backend endpoint is temporarily unavailable.
    const failures: string[] = [];
    if (accessResult.status === 'fulfilled') {
      setGrants(
        Array.isArray(accessResult.value.data.grants) ? accessResult.value.data.grants : [],
      );
    } else {
      console.error('Failed to load shared mailbox access:', accessResult.reason);
      failures.push('shared mailbox access');
    }

    if (mailboxResult.status === 'fulfilled') {
      const addresses = [
        ...new Set(
          (mailboxResult.value.data.mailboxes || [])
            .map((item: Mailbox) => item.address)
            .filter(Boolean),
        ),
      ] as string[];
      setMailboxes(addresses);
      setEmail((current) => current || addresses[0] || '');
      setPrimaryEmail((current) => current || addresses[0] || '');
    } else {
      console.error('Failed to load available mailboxes:', mailboxResult.reason);
      failures.push('available mailbox list');
    }

    if (failures.length) {
      toast.error(
        `Could not load ${failures.join(' and ')}. Other mailbox data remains available.`,
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) {
      setPeople([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const { data } = await axios.get('/api/admin/mail-access', { params: { q: term } });
        if (active) setPeople(Array.isArray(data.people) ? data.people : []);
      } catch (error: any) {
        if (active) toast.error(error?.response?.data?.error || 'Could not search linked staff');
      } finally {
        if (active) setSearching(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const toggle = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );

  const add = async () => {
    if (!email || (selected.length === 0 && !department)) return;
    setSaving(true);
    try {
      await axios.post('/api/admin/mail-access', {
        email,
        discordIds: selected,
        ...(department ? { department } : {}),
      });
      toast.success(
        `Access granted to ${selected.length} staff member${selected.length === 1 ? '' : 's'}`,
      );
      setSelected([]);
      setQuery('');
      setPeople([]);
      await load();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not grant mailbox access');
    } finally {
      setSaving(false);
    }
  };

  const assignPrimary = async () => {
    if (!primaryPerson) return;
    setSaving(true);
    try {
      if (assignmentMode === 'create') {
        await axios.post('/api/admin/mailboxes', {
          action: 'create',
          discordId: primaryPerson,
          username: newMailboxName,
        });
        toast.success('New mailbox created and assigned');
      } else {
        await axios.post('/api/admin/mailboxes', {
          action: 'assign',
          discordId: primaryPerson,
          email: primaryEmail,
        });
        toast.success('Mailbox assigned');
      }
      setPrimaryPerson('');
      setNewMailboxName('');
      await load();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not assign mailbox');
    } finally {
      setSaving(false);
    }
  };

  const migrateIdentities = async () => {
    setMigrating(true);
    try {
      const { data } = await axios.post('/api/admin/mail-migrate');
      toast.success(
        `Mailbox identity sync complete: ${data.linked} identities linked, ${data.unmatched} unmatched, ${data.refreshed} Roblox profiles refreshed, ${data.pendingRefresh ?? 0} profiles remaining for later runs.`,
      );
      if (Array.isArray(data.profileErrors) && data.profileErrors.length) {
        toast.error(`${data.profileErrors.length} Roblox profile lookups need another attempt.`);
      }
      await load();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not migrate mailbox identities');
    } finally {
      setMigrating(false);
    }
  };

  const remove = async (grant: Grant) => {
    setSaving(true);
    try {
      await axios.delete('/api/admin/mail-access', {
        data: { discordId: grant.discordId, email: grant.email },
      });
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
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h3 className='text-sm font-semibold text-zinc-900 dark:text-white'>
            Shared mailbox access
          </h3>
          <p className='mt-1 text-sm text-zinc-500 dark:text-zinc-400'>
            Select an existing Parkside email address, then add multiple linked staff accounts. Each
            person retains their own access record.
          </p>
        </div>
        <button
          type='button'
          onClick={() => void migrateIdentities()}
          disabled={migrating || loading}
          className='inline-flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-white/10 dark:text-zinc-200 dark:hover:bg-white/5'
        >
          <IconRefresh className={migrating ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
          {migrating ? 'Syncing identities…' : 'Sync Roblox profiles'}
        </button>
      </div>

      <div className='space-y-4 rounded-xl border border-zinc-200 p-4 dark:border-white/10'>
        <div>
          <h4 className='text-sm font-semibold text-zinc-900 dark:text-white'>
            Individual mailbox assignment
          </h4>
          <p className='mt-1 text-xs text-zinc-500'>
            Assign one existing email to one staff member, or create a new Parkside address for
            them.
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          <button
            type='button'
            onClick={() => setAssignmentMode('existing')}
            className={`rounded-lg px-3 py-2 text-xs font-medium ${assignmentMode === 'existing' ? 'bg-primary text-white' : 'bg-zinc-100 text-zinc-600 dark:bg-white/5 dark:text-zinc-300'}`}
          >
            Assign existing email
          </button>
          <button
            type='button'
            onClick={() => setAssignmentMode('create')}
            className={`rounded-lg px-3 py-2 text-xs font-medium ${assignmentMode === 'create' ? 'bg-primary text-white' : 'bg-zinc-100 text-zinc-600 dark:bg-white/5 dark:text-zinc-300'}`}
          >
            Create new email
          </button>
        </div>
        {assignmentMode === 'existing' ? (
          <label className='block space-y-1 text-xs font-medium text-zinc-500'>
            Existing mailbox
            <select
              value={primaryEmail}
              onChange={(event) => setPrimaryEmail(event.target.value)}
              className='w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2.5 text-sm text-zinc-900 dark:border-white/10 dark:text-white'
            >
              <option value=''>Select an available mailbox</option>
              {mailboxes.map((address) => (
                <option
                  key={address}
                  value={address}
                >
                  {address}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className='block space-y-1 text-xs font-medium text-zinc-500'>
            New mailbox username
            <input
              value={newMailboxName}
              onChange={(event) => setNewMailboxName(event.target.value)}
              placeholder='e.g. alex'
              className='w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2.5 text-sm text-zinc-900 dark:border-white/10 dark:text-white'
            />
            <span className='block text-xs text-zinc-500'>
              Address will use the configured Parkside mail domain.
            </span>
          </label>
        )}
        <label className='block space-y-1 text-xs font-medium text-zinc-500'>
          Search staff account
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder='Search Roblox or Discord username'
            className='w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2.5 text-sm text-zinc-900 dark:border-white/10 dark:text-white'
          />
        </label>
        <label className='block space-y-1 text-xs font-medium text-zinc-500'>
          Staff member
          <select
            value={primaryPerson}
            onChange={(event) => setPrimaryPerson(event.target.value)}
            className='w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2.5 text-sm text-zinc-900 dark:border-white/10 dark:text-white'
          >
            <option value=''>Search staff below, then select a result</option>
            {people.map((person) => (
              <option
                key={person.discordId}
                value={person.discordId}
              >
                {person.username} (@{person.discordUsername})
              </option>
            ))}
          </select>
        </label>
        <button
          type='button'
          disabled={
            saving ||
            !primaryPerson ||
            (assignmentMode === 'existing' ? !primaryEmail : !newMailboxName.trim())
          }
          onClick={() => void assignPrimary()}
          className='rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50'
        >
          {saving
            ? 'Saving…'
            : assignmentMode === 'create'
              ? 'Create and assign mailbox'
              : 'Assign mailbox'}
        </button>
      </div>

      <div className='space-y-4 rounded-xl border border-zinc-200 p-4 dark:border-white/10'>
        <label className='block space-y-1 text-xs font-medium text-zinc-500'>
          Mailbox email
          <select
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className='w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2.5 text-sm text-zinc-900 outline-none dark:border-white/10 dark:text-white'
          >
            <option value=''>Select an existing mailbox</option>
            {mailboxes.map((address) => (
              <option
                key={address}
                value={address}
              >
                {address}
              </option>
            ))}
          </select>
        </label>
        <label className='block space-y-1 text-xs font-medium text-zinc-500'>
          Find linked staff
          <div className='relative'>
            <IconSearch className='absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400' />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder='Search Roblox or Discord username'
              className='w-full rounded-lg border border-zinc-200 bg-transparent py-2.5 pr-3 pl-9 text-sm text-zinc-900 outline-none focus:border-primary dark:border-white/10 dark:text-white'
            />
          </div>
        </label>
        <label className='block space-y-1 text-xs font-medium text-zinc-500'>
          Optional department access
          <select
            value={department}
            onChange={(event) => setDepartment(event.target.value)}
            className='w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2.5 text-sm text-zinc-900 dark:border-white/10 dark:text-white'
          >
            <option value=''>Selected people only</option>
            <option value='Senior Management'>Senior Management</option>
            <option value='Development'>Development</option>
            <option value='Intern Corporate'>Intern Corporate</option>
            <option value='Human Resources'>Human Resources</option>
            <option value='Operations'>Operations</option>
            <option value='Marketing'>Marketing</option>
            <option value='Public Relations'>Public Relations</option>
          </select>
          <span className='block text-xs text-zinc-500'>
            Selecting a department grants the mailbox to its eligible members as well as any
            individually selected people.
          </span>
        </label>
        {searching && (
          <div className='flex items-center gap-2 text-xs text-zinc-500'>
            <IconLoader2 className='h-4 w-4 animate-spin' /> Searching linked accounts…
          </div>
        )}
        {people.length > 0 && (
          <div className='max-h-72 overflow-y-auto rounded-lg border border-zinc-200 dark:border-white/10'>
            {people.map((person) => (
              <label
                key={person.discordId}
                className='flex cursor-pointer items-center gap-3 border-b border-zinc-100 px-3 py-2.5 last:border-0 hover:bg-zinc-50 dark:border-white/5 dark:hover:bg-white/5'
              >
                <input
                  type='checkbox'
                  checked={selected.includes(person.discordId)}
                  onChange={() => toggle(person.discordId)}
                  className='h-4 w-4 accent-current'
                />
                <img
                  src={person.picture}
                  alt=''
                  className='h-9 w-9 rounded-full object-cover'
                />
                <span className='min-w-0 flex-1'>
                  <span className='block truncate text-sm font-medium text-zinc-900 dark:text-white'>
                    {person.username}
                  </span>
                  <span className='block truncate text-xs text-zinc-500'>
                    @{person.discordUsername} · Discord {person.discordId}
                  </span>
                  <span className='block truncate text-xs text-zinc-500'>
                    Roblox {person.robloxId || 'Not linked'} · Group rank{' '}
                    {person.rankId ?? 'Unavailable'}
                  </span>
                </span>
                {selected.includes(person.discordId) && (
                  <span className='text-xs font-medium text-primary'>Selected</span>
                )}
              </label>
            ))}
          </div>
        )}
        {query.trim().length >= 2 && !searching && people.length === 0 && (
          <p className='text-xs text-zinc-500'>No linked staff accounts matched that search.</p>
        )}
        {(selected.length > 0 || department) && (
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <p className='text-sm text-zinc-500'>
              {selected.length} individual account{selected.length === 1 ? '' : 's'} selected
              {department ? ` plus ${department}` : ''}
            </p>
            <button
              type='button'
              disabled={saving || !email}
              onClick={() => void add()}
              className='inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50'
            >
              {saving ? (
                <IconLoader2 className='h-4 w-4 animate-spin' />
              ) : (
                <IconUserPlus className='h-4 w-4' />
              )}{' '}
              Grant access
            </button>
          </div>
        )}
        {selected.length === 0 && (
          <p className='text-xs text-zinc-500'>Search for staff and select one or more accounts.</p>
        )}
      </div>

      <div className='overflow-hidden rounded-xl border border-zinc-200 dark:border-white/10'>
        <div className='border-b border-zinc-200 px-4 py-3 text-sm font-semibold text-zinc-900 dark:border-white/10 dark:text-white'>
          Current shared access
        </div>
        {loading ? (
          <div className='flex justify-center p-8'>
            <IconLoader2 className='h-5 w-5 animate-spin text-zinc-400' />
          </div>
        ) : grants.length === 0 ? (
          <p className='p-6 text-center text-sm text-zinc-500'>
            No shared mailbox access has been configured.
          </p>
        ) : (
          <ul className='divide-y divide-zinc-100 dark:divide-white/5'>
            {grants.map((grant) => (
              <li
                key={grant.discordId + ':' + grant.email}
                className='flex items-center gap-3 px-4 py-3'
              >
                <img
                  src={grant.avatarUrl || '/images/default-avatar.png'}
                  alt=''
                  className='h-9 w-9 rounded-full object-cover'
                />
                <div className='min-w-0 flex-1'>
                  <p className='truncate text-sm font-medium text-zinc-900 dark:text-white'>
                    {grant.username}
                  </p>
                  <p className='truncate text-xs text-zinc-500'>
                    {grant.email} · {grant.groupRole || 'Staff'} · {grant.discordId}
                  </p>
                  <p className='truncate text-xs text-zinc-500'>
                    Roblox {grant.robloxId || 'Not linked'} · Group rank{' '}
                    {grant.rankId || 'Unavailable'}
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
