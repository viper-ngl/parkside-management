import EmailSettings, { type EmailSettingsHandle } from '@/components/settings/instance/email';
import Topbar from '@/components/topbar';
import { withAuthSsr } from '@/lib/withAuth';
import { IconLoader2, IconMail, IconShieldCheck } from '@tabler/icons-react';
import type { NextPage } from 'next';
import Head from 'next/head';
import { useRef, useState } from 'react';

export const getServerSideProps = withAuthSsr(async ({ req }) => {
  if (!req.auth.session?.user?.isOwner) {
    return { redirect: { destination: '/mail', permanent: false } };
  }
  return { props: {} };
});

const MailAdministration: NextPage = () => {
  const settingsRef = useRef<EmailSettingsHandle>(null);
  const [dirty, setDirty] = useState(false);
  const [locked, setLocked] = useState(false);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!settingsRef.current || saving) return;
    setSaving(true);
    try {
      const saved = await settingsRef.current.save();
      if (saved) setDirty(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Head>
        <title>Mail administration | Parkside Management</title>
      </Head>
      <Topbar />
      <main className='min-h-[calc(100vh-4rem)] bg-zinc-50 px-4 py-8 dark:bg-zinc-950 sm:px-6 lg:px-8'>
        <div className='mx-auto max-w-5xl'>
          <div className='mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end'>
            <div>
              <div className='mb-2 inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary'>
                <IconShieldCheck size={14} /> Owner administration
              </div>
              <h1 className='flex items-center gap-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-white'>
                <IconMail size={23} /> Mail system
              </h1>
              <p className='mt-1 max-w-2xl text-sm text-zinc-500 dark:text-zinc-400'>
                Configure Parkside email delivery, mailbox domains, inbound webhooks and staff
                mailbox access.
              </p>
            </div>
            <button
              type='button'
              onClick={() => void save()}
              disabled={!dirty || locked || saving}
              className='inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-45'
            >
              {saving ? (
                <IconLoader2
                  size={16}
                  className='animate-spin'
                />
              ) : null}
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
          <EmailSettings
            ref={settingsRef}
            onDirtyChange={setDirty}
            onLockedChange={setLocked}
          />
        </div>
      </main>
    </>
  );
};

export default MailAdministration;
