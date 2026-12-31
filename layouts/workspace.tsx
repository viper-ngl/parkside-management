import WorkspaceBirthdayPrompt from '@/components/bdayprompt';
import Sidebar from '@/components/sidebar';
import type { LayoutProps } from '@/layoutTypes';
import { workspacestate } from '@/state';
import axios from 'axios';
import clsx from 'clsx';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect, useRef, useState } from 'react';
import { useRecoilState } from 'recoil';

const workspace: LayoutProps = ({ children }) => {
  const [workspace, setWorkspace] = useRecoilState(workspacestate);
  const router = useRouter();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [sidebarPreferenceLoaded, setSidebarPreferenceLoaded] = useState(false);

  useEffect(() => {
    try {
      setIsCollapsed(window.localStorage.getItem('parkside-sidebar-collapsed') === 'true');
    } catch {
      // Keep the default expanded sidebar when storage is unavailable.
    } finally {
      setSidebarPreferenceLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!sidebarPreferenceLoaded) return;
    try {
      window.localStorage.setItem('parkside-sidebar-collapsed', String(isCollapsed));
    } catch {
      // Sidebar state remains usable for this session without storage.
    }
  }, [isCollapsed, sidebarPreferenceLoaded]);
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!router.isReady) return;

    const id = router.query.id;
    if (!id || typeof id !== 'string') {
      setWorkspaceLoading(false);
      return;
    }

    const groupId = Number(id);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) {
      setWorkspaceLoading(false);
      void router.replace('/');
      return;
    }

    if (workspace.groupId === groupId && workspace.groupName) {
      setWorkspaceLoading(false);
      return;
    }

    setWorkspaceLoading(true);
    const requestId = ++requestIdRef.current;

    void (async () => {
      try {
        const res = await axios.get(`/api/workspace/${id}`);
        if (requestId !== requestIdRef.current) return;
        if (!res.data?.success || res.data.workspace?.groupId !== groupId) {
          throw new Error('Workspace response did not match the requested group.');
        }
        setWorkspace(res.data.workspace);
        setWorkspaceLoading(false);
      } catch {
        if (requestId !== requestIdRef.current) return;
        setWorkspaceLoading(false);
        void router.push('/');
      }
    })();
  }, [
    router,
    router.isReady,
    router.query.id,
    setWorkspace,
    workspace.groupId,
    workspace.groupName,
  ]);

  return (
    <div className='h-screen bg-zinc-50 dark:bg-zinc-950'>
      <Head>
        <title>{workspace.groupName ? `Orbit - ${workspace.groupName}` : 'Loading...'}</title>
        <link
          rel='icon'
          href={`${workspace.groupThumbnail}`}
        />
      </Head>
      <div className='flex h-screen overflow-hidden'>
        <Sidebar
          isCollapsed={isCollapsed}
          setIsCollapsed={setIsCollapsed}
        />

        <main
          className={clsx('flex-1 overflow-y-auto bg-zinc-50 dark:bg-zinc-950', 'pb-20 lg:pb-0')}
        >
          <div className='relative z-10'>
            {workspaceLoading ? (
              <div className='mx-auto flex min-h-[45vh] max-w-6xl items-center justify-center px-6'>
                <div className='w-full max-w-md space-y-4 animate-pulse'>
                  <div className='h-7 w-48 rounded-lg bg-zinc-200 dark:bg-zinc-800' />
                  <div className='h-4 w-72 max-w-full rounded bg-zinc-100 dark:bg-zinc-900' />
                  <div className='grid grid-cols-1 gap-3 pt-4 sm:grid-cols-2'>
                    <div className='h-28 rounded-2xl bg-zinc-100 dark:bg-zinc-900' />
                    <div className='h-28 rounded-2xl bg-zinc-100 dark:bg-zinc-900' />
                  </div>
                </div>
              </div>
            ) : (
              children
            )}
          </div>
          {!workspaceLoading && router.query.id && (
            <WorkspaceBirthdayPrompt workspaceId={router.query.id as string} />
          )}
        </main>
      </div>
    </div>
  );
};

export default workspace;
