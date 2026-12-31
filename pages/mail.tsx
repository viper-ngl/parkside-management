'use client';

import ComposeDialog from '@/components/mail/ComposeDialog';
import { EMPTY_DRAFT, type ComposeDraft } from '@/components/mail/draft';
import ListHeader from '@/components/mail/ListHeader';
import MailSidebar from '@/components/mail/MailSidebar';
import MessageList from '@/components/mail/MessageList';
import MessageView from '@/components/mail/MessageView';
import { filterMessages } from '@/components/mail/search';
import Topbar from '@/components/topbar';
import { WorkspacesEmptyState } from '@/components/workspaces/shell';
import { useMailFolder } from '@/hooks/useMailFolder';
import { useMailMessage } from '@/hooks/useMailMessage';
import { useMailShortcuts } from '@/hooks/useMailShortcuts';
import { useMailSummary } from '@/hooks/useMailSummary';
import { getApiErrorMessage } from '@/utils/apiErrorMessage';
import { mailApi } from '@/utils/mailbox/client';
import type { MailFolder, MailSummary } from '@/utils/mailbox/types';
import { IconMailOff } from '@tabler/icons-react';
import clsx from 'clsx';
import type { NextPage } from 'next';
import Head from 'next/head';
import { useMemo, useState } from 'react';
import { toast } from 'react-hot-toast';

const Mail: NextPage = () => {
  const summary = useMailSummary();
  const [folder, setFolder] = useState<MailFolder>('inbox');
  const [selectedMailbox, setSelectedMailbox] = useState<string>('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ComposeDraft | null>(null);
  const [query, setQuery] = useState('');
  const [replyFocusToken, setReplyFocusToken] = useState(0);

  const live = summary.enabled;
  const mailbox = selectedMailbox || summary.address || '';
  const list = useMailFolder(folder, live, mailbox);
  const { message, loading: messageLoading } = useMailMessage(live ? selectedId : null, mailbox);

  const visibleMessages = useMemo(
    () => filterMessages(list.messages, query),
    [list.messages, query],
  );
  const address = mailbox;
  const unread = summary.unread;
  const listLoading = !summary.loaded || list.loading;

  const run = async (action: () => Promise<void>, failure: string) => {
    try {
      await action();
    } catch (error) {
      toast.error(getApiErrorMessage(error, failure));
    }
  };

  const changeFolder = (next: MailFolder) => {
    setFolder(next);
    setSelectedId(null);
    setQuery('');
  };

  const openMessage = (item: MailSummary) => {
    setSelectedId(item.id);
    if (item.read) return;

    list.patchMessage(item.id, { read: true });
    void run(async () => {
      await mailApi.setRead(item.id, true, mailbox);
      await summary.refresh();
    }, 'Failed to mark as read');
  };

  const toggleRead = (item: MailSummary) => {
    const read = !item.read;

    list.patchMessage(item.id, { read });
    void run(async () => {
      try {
        await mailApi.setRead(item.id, read, mailbox);
        await summary.refresh();
      } catch (error) {
        list.patchMessage(item.id, { read: item.read });
        throw error;
      }
    }, 'Failed to update the message');
  };

  const markSelectedUnread = () => {
    const item = list.messages.find(({ id }) => id === selectedId);
    if (!item) return;

    setSelectedId(null);
    toggleRead({ ...item, read: true });
  };

  const deleteMessage = (item: MailSummary) => {
    void run(async () => {
      await mailApi.remove(item.id, mailbox);
      list.removeMessage(item.id);
      if (selectedId === item.id) setSelectedId(null);
      await summary.refresh();
      toast.success('Message deleted');
    }, 'Failed to delete the message');
  };

  const stepSelection = (offset: number) => {
    const index = visibleMessages.findIndex(({ id }) => id === selectedId);
    const target = visibleMessages[index === -1 ? 0 : index + offset];
    if (target) openMessage(target);
  };

  const selectedItem = list.messages.find(({ id }) => id === selectedId);

  useMailShortcuts(
    {
      onNext: () => stepSelection(1),
      onPrevious: () => stepSelection(-1),
      onCompose: () => setDraft(EMPTY_DRAFT),
      onReply: () => message && setReplyFocusToken((token) => token + 1),
      onDelete: () => selectedItem && deleteMessage(selectedItem),
      onClose: () => setSelectedId(null),
    },
    live && draft === null,
  );

  const handleSent = () => {
    setDraft(null);
    if (folder === 'sent') list.reload();
  };

  const suspended = summary.loaded && summary.suspended;

  return (
    <>
      <Head>
        <title>Mail · Orbit</title>
      </Head>

      <div className='min-h-screen overflow-hidden bg-white dark:bg-zinc-950'>
        <Topbar />

        {suspended ? (
          <div className='relative px-4 py-16'>
            <WorkspacesEmptyState
              icon={IconMailOff}
              title='Your mailbox is suspended'
              description='An instance owner has suspended this mailbox. You cannot send or receive mail until it is restored.'
            />
          </div>
        ) : !summary.loaded ? (
          <main className='flex h-[calc(100dvh-4rem)] items-center justify-center px-4 py-4'>
            <div className='h-9 w-9 animate-pulse rounded-full bg-primary/25' />
          </main>
        ) : live ? (
          <main className='flex h-[calc(100dvh-4rem)] min-h-[34rem] w-full overflow-hidden border-t border-zinc-200 bg-white dark:border-white/10 dark:bg-zinc-950'>
              <MailSidebar
                folder={folder}
                unread={unread}
                address={address}
                mailboxes={summary.mailboxes}
                selectedMailbox={mailbox}
                primaryAddress={summary.address || ''}
                onMailboxChange={(next) => {
                  setSelectedMailbox(next);
                  setSelectedId(null);
                  setQuery('');
                }}
                onFolderChange={changeFolder}
                onCompose={() => setDraft(EMPTY_DRAFT)}
              />

              <section
                className={clsx(
                  'flex min-h-0 w-full flex-col border-r border-zinc-200 bg-white lg:w-[25rem] lg:shrink-0 dark:border-white/10 dark:bg-zinc-950',
                  selectedId ? 'hidden lg:flex' : 'flex',
                )}
              >
                <ListHeader
                  folder={folder}
                  unread={unread}
                  query={query}
                  refreshing={list.loading}
                  onFolderChange={changeFolder}
                  onQueryChange={setQuery}
                  onRefresh={list.reload}
                  onCompose={() => setDraft(EMPTY_DRAFT)}
                />
                <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain'>
                  <MessageList
                    messages={visibleMessages}
                    selectedId={selectedId}
                    loading={listLoading}
                    loadingMore={list.loadingMore}
                    hasMore={list.hasMore && query.trim() === ''}
                    sent={folder === 'sent'}
                    searching={query.trim() !== ''}
                    onSelect={openMessage}
                    onToggleRead={toggleRead}
                    onDelete={deleteMessage}
                    onLoadMore={() => void list.loadMore()}
                  />
                </div>
              </section>

              <section
                className={clsx(
                  'min-w-0 flex-1 bg-white dark:bg-zinc-950',
                  selectedId ? 'flex' : 'hidden lg:flex',
                )}
              >
                <MessageView
                  message={message}
                  loading={messageLoading}
                  hasSelection={selectedId !== null}
                  ownAddress={address}
                  replyFocusToken={replyFocusToken}
                  onBack={() => setSelectedId(null)}
                  onReply={() => setReplyFocusToken((token) => token + 1)}
                  onToggleRead={markSelectedUnread}
                  onDelete={() => selectedItem && deleteMessage(selectedItem)}
                  onExpandReply={setDraft}
                  onReplySent={() => folder === 'sent' && list.reload()}
                />
              </section>
          </main>
        ) : (
          <div className='relative px-4 py-16'>
            <WorkspacesEmptyState
              icon={IconMailOff}
              title='Mail is not available for your account'
              description='Mailboxes are either turned off for this instance, or your role does not include the “Use mailbox” permission. Ask a workspace admin for access.'
            />
          </div>
        )}
      </div>

      <ComposeDialog
        draft={draft}
        from={address}
        email={mailbox}
        onClose={() => setDraft(null)}
        onSent={handleSent}
      />
    </>
  );
};

export default Mail;
