'use client';

export default function LoadingScreen({ done }: { done: boolean }) {
  return (
    <div
      role='status'
      aria-live='polite'
      aria-label='Loading Parkside'
      className='flex min-h-screen flex-col items-center justify-center gap-5 bg-zinc-50 px-6 text-center dark:bg-zinc-950'
    >
      <div className='flex h-14 w-14 items-center justify-center rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900'>
        <span
          className={`h-6 w-6 rounded-full border-[3px] border-zinc-200 border-t-primary dark:border-zinc-700 dark:border-t-primary ${done ? '' : 'animate-spin'}`}
        />
      </div>
      <div className='space-y-1'>
        <p className='text-sm font-semibold tracking-tight text-zinc-900 dark:text-white'>
          Parkside Management
        </p>
        <p className='text-xs text-zinc-500 dark:text-zinc-400'>Preparing your workspace…</p>
      </div>
    </div>
  );
}
