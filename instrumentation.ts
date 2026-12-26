export async function register() {
  // Cloudflare Workers may expose the Node.js compatibility runtime, but they
  // must not start long-lived Node services or perform database maintenance
  // during isolate startup. Enable these tasks only on a dedicated Node.js host.
  if (
    process.env.NEXT_RUNTIME !== 'nodejs' ||
    process.env.ENABLE_NODE_STARTUP_TASKS !== 'true'
  ) {
    return;
  }

  const { closeActiveSessions } = await import('./utils/closesessions');
  await closeActiveSessions();

  const { initCronJobs } = await import('./utils/cronJobs');
  await initCronJobs();

  const cache = await import('./utils/cache');
  await cache.clear();

  console.log('[STARTUP] Node.js startup tasks completed');
}
