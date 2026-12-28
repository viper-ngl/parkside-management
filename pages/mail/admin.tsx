import MailboxDirectory from '@/components/settings/instance/MailboxDirectory';
import Topbar from '@/components/topbar';
import { withAuthSsr } from '@/lib/withAuth';
import MailAccessPanel from '@/components/settings/MailAccessPanel';
import { IconMail, IconShieldCheck } from '@tabler/icons-react';
import type { NextPage } from 'next';
import Head from 'next/head';

export const getServerSideProps = withAuthSsr(async ({ req }) => {
  if (!req.auth.session?.user?.isOwner)
    return { redirect: { destination: '/mail', permanent: false } };
  return { props: {} };
});

const MailAdministration: NextPage = () => (
  <>
    <Head>
      <title>Mail administration | Parkside Management</title>
    </Head>
    <Topbar />
    <main className='min-h-[calc(100vh-4rem)] bg-zinc-50 px-4 py-8 dark:bg-zinc-950 sm:px-6 lg:px-8'>
      <div className='mx-auto max-w-5xl'>
        <div className='mb-6'>
          <div className='mb-2 inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary'>
            <IconShieldCheck size={14} /> Owner administration
          </div>
          <h1 className='flex items-center gap-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-white'>
            <IconMail size={23} /> Parkside Mail
          </h1>
          <p className='mt-1 max-w-2xl text-sm text-zinc-500 dark:text-zinc-400'>
            Mailbox assignments and delivery are managed by the Parkside backend. Suspend or restore
            an assigned mailbox below.
          </p>
        </div>
        <section className='rounded-2xl border border-zinc-200/70 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900/60'>
          <MailboxDirectory enabled />
        </section>
        <section className='mt-5 rounded-2xl border border-zinc-200/70 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900/60'>
          <MailAccessPanel />
        </section>
      </div>
    </main>
  </>
);

export default MailAdministration;
