#!/usr/bin/env node
// Free a TCP port before starting the dev server. Used by `predev` so that
// re-running `npm run dev` after a crashed/orphaned vite process doesn't fail
// with EADDRINUSE.
//
// Usage: node scripts/kill-port.js <port>
// macOS / Linux only (uses lsof). Windows would need netstat + taskkill.

import { execSync } from 'node:child_process';

const port = process.argv[2];
if (!port) {
  console.error('[kill-port] usage: kill-port.js <port>');
  process.exit(2);
}

try {
  // -ti = terse output (PIDs only), TCP listeners on the given port.
  const pids = execSync(`lsof -ti tcp:${port}`, { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim()
    .split('\n')
    .filter(Boolean);

  if (pids.length === 0) {
    process.exit(0);
  }

  for (const pid of pids) {
    try {
      execSync(`kill -9 ${pid}`, { stdio: 'ignore' });
      console.log(`[kill-port] freed :${port} (pid ${pid})`);
    } catch {
      // Process may have already exited between lsof and kill; ignore.
    }
  }
} catch {
  // lsof exits non-zero when nothing matches — that's the happy path.
  process.exit(0);
}
