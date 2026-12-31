import MailboxDirectory from '@/components/settings/instance/MailboxDirectory';
import MailAccessPanel from '@/components/settings/MailAccessPanel';
import Topbar from '@/components/topbar';
import { withAuthSsr } from '@/lib/withAuth';
import { IconArrowLeft, IconMail, IconShieldCheck, IconUsers } from '@tabler/icons-react';
import type { NextPage } from 'next';
import Head from 'next/head';
import Link from 'next/link';

export const getServerSideProps = withAuthSsr(async ({ req }) => {
  if (!req.auth.session?.user?.isOwner)
    return { redirect: { destination: '/mail', permanent: false } };
  return { props: {} };
});

const MailAdministration: NextPage = () => (
  <>
    <Head>
      <title>Manage mailboxes | Parkside Management</title>
    </Head>
    <Topbar />
    <main className='min-h-[calc(100vh-4rem)] bg-zinc-50 px-4 py-8 dark:bg-zinc-950 sm:px-6 lg:px-8'>
      <div className='mx-auto max-w-6xl'>
        <Link
          href='/mail'
          className='mb-6 inline-flex items-center gap-2 text-sm font-medium text-zinc-500 transition-colors hover:text-zinc-900 dark:hover:text-white'
        >
          <IconArrowLeft
            size={16}
            stroke={1.8}
          />
          Back to inbox
        </Link>

        <header className='mb-8 border-b border-zinc-200 pb-6 dark:border-white/10'>
          <div className='mb-2 inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary'>
            <IconShieldCheck size={14} />
            Owner administration
          </div>
          <h1 className='flex items-center gap-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-white'>
            <IconMail size={24} />
            Manage mailboxes
          </h1>
          <p className='mt-2 max-w-2xl text-sm leading-6 text-zinc-500 dark:text-zinc-400'>
            Manage shared department mailboxes, control staff access, and assign or suspend
            individual Parkside email accounts.
          </p>
        </header>

        <section className='mb-8'>
          <div className='mb-4 flex items-center gap-3'>
            <div className='flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary'>
              <IconUsers size={18} />
            </div>
            <div>
              <h2 className='text-base font-semibold text-zinc-900 dark:text-white'>Groups</h2>
              <p className='text-xs text-zinc-500 dark:text-zinc-400'>
                Shared mailboxes and the staff members who can access them.
              </p>
            </div>
          </div>
          <div className='rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-6 dark:border-white/10 dark:bg-zinc-900/60'>
            <MailAccessPanel />
          </div>
        </section>

        <section>
          <div className='mb-4 flex items-center gap-3'>
            <div className='flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary'>
              <IconShieldCheck size={18} />
            </div>
            <div>
              <h2 className='text-base font-semibold text-zinc-900 dark:text-white'>People</h2>
              <p className='text-xs text-zinc-500 dark:text-zinc-400'>
                Review assigned mailboxes and suspend or restore individual accounts.
              </p>
            </div>
          </div>
          <div className='rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-6 dark:border-white/10 dark:bg-zinc-900/60'>
            <MailboxDirectory enabled />
          </div>
        </section>

        <p className='mt-6 text-xs leading-5 text-zinc-500 dark:text-zinc-400'>
          Staff eligibility and mailbox access are checked by the Parkside backend. Roblox rank
          changes may take up to an hour to appear after synchronization.
        </p>
      </div>
    </main>
  </>
);

export default MailAdministration;
