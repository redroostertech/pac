#!/usr/bin/env node
// Bundle electron/preload.ts → dist-electron/preload.cjs as pure CommonJS.
//
// Why this exists:
//   vite-plugin-electron defaults to ESM output when package.json has
//   "type": "module", which produces a `.cjs`-named file with ESM `import`
//   statements at the top — that fails to load in Electron's preload context
//   ("Cannot use import statement outside a module"). esbuild gives us a
//   deterministic CJS bundle without depending on the plugin's internal
//   format-resolution logic.
//
// Usage:
//   node scripts/build-preload.mjs           # one-shot build
//   node scripts/build-preload.mjs --watch   # rebuild on save (for dev)

import { build, context } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const entry = resolve(root, 'electron/preload.ts');
const outfile = resolve(root, 'dist-electron/preload.cjs');

mkdirSync(dirname(outfile), { recursive: true });

const options = {
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  // Electron is provided by the runtime — never bundle it.
  external: ['electron'],
  sourcemap: 'inline',
  logLevel: 'info',
};

const watch = process.argv.includes('--watch');

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  // Keep the process alive; vite will still own dev-server lifecycle.
  process.stdin.resume();
} else {
  await build(options);
}
