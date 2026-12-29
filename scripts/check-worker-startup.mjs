import { spawnSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const config = 'wrangler.production.jsonc';
const result = spawnSync('npx', ['wrangler', 'check', 'startup', '--config', config], {
  encoding: 'utf8',
  stdio: ['inherit', 'pipe', 'pipe'],
});

if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);

async function findProfiles(directory) {
  const matches = [];
  let entries;

  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return matches;
  }

  for (const entry of entries) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      matches.push(...(await findProfiles(path)));
    } else if (entry.isFile() && entry.name === 'worker.cpuprofile') {
      matches.push(path);
    }
  }

  return matches;
}

const profiles = await findProfiles(resolve('.wrangler/tmp'));
const profileStats = await Promise.all(
  profiles.map(async (path) => ({ path, modified: (await stat(path)).mtimeMs })),
);
profileStats.sort((a, b) => b.modified - a.modified);

if (!profiles.length) {
  console.log('[startup-profile] Wrangler did not emit a worker.cpuprofile file.');
} else {
  const profilePath = profileStats[0].path;
  const profile = JSON.parse(await readFile(profilePath, 'utf8'));
  const nodes = new Map((profile.nodes ?? []).map((node) => [node.id, node]));
  const totals = new Map();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];

  samples.forEach((nodeId, index) => {
    const node = nodes.get(nodeId);
    if (!node) return;

    const frame = node.callFrame ?? {};
    const key = [frame.url ?? '', frame.lineNumber ?? -1, frame.functionName ?? '(anonymous)'].join(
      ':',
    );
    const entry = totals.get(key) ?? {
      function: frame.functionName || '(anonymous)',
      url: frame.url || '(runtime)',
      line: frame.lineNumber ?? -1,
      hits: 0,
      sampledMicroseconds: 0,
    };

    entry.hits += 1;
    entry.sampledMicroseconds += deltas[index] ?? 0;
    totals.set(key, entry);
  });

  const hottest = [...totals.values()]
    .sort((a, b) => b.sampledMicroseconds - a.sampledMicroseconds)
    .slice(0, 25)
    .map((entry) => ({
      ...entry,
      sampledMilliseconds: Number((entry.sampledMicroseconds / 1000).toFixed(2)),
      sampledMicroseconds: undefined,
    }));

  console.log(
    `[startup-profile] Parsed ${profilePath}; top sampled frames (local profile, not Cloudflare's exact startup timing):`,
  );
  console.log(JSON.stringify(hottest, null, 2));
}

if (result.error) {
  console.error('[startup-profile] Wrangler check could not start:', result.error.message);
} else if (result.status !== 0) {
  console.error(
    `[startup-profile] Wrangler check exited with status ${result.status}; deployment will still run so Cloudflare remains the final validator.`,
  );
}
