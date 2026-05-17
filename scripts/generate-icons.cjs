#!/usr/bin/env node
//
// generate-icons.js
//
// End-to-end icon pipeline:
//
//   1. Run generate-dock-icon.js to (re)compose the master 1024×1024 squircle.
//   2. Lanczos-resample down to 16 / 32 / 64 / 128 / 256 / 512 / 1024.
//      Lanczos handles the sharp squircle edge cleanly — bilinear blurs the
//      anti-aliased pixels and bicubic over-sharpens the curve.
//   3. Stage Apple's required filenames in a temp `pac.iconset/` directory
//      (10 entries, 7 unique sizes — Apple's @2x naming convention).
//   4. Run `iconutil -c icns` to produce the multi-resolution `.icns`.
//   5. Leave individual sized PNGs in `resources/icons/` for runtime use
//      (Electron's BrowserWindow / dock setIcon eats PNG directly in dev).
//
// Windows `.ico` is intentionally skipped — would require an npm dep
// (to-ico / png-to-ico) and PAC isn't shipping a Windows installer yet.
// When that need arrives, install one and add a small step to this script.
//
// Run via: `npm run generate:icons`

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { OUT_PATH: BASE_PNG } = require('./generate-dock-icon.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(REPO_ROOT, 'resources', 'icons');
const ICNS_PATH = path.join(OUT_DIR, 'icon.icns');

// Apple's iconset filename schedule. Left column is the file Apple wants,
// right is the pixel size. Same size can appear twice (e.g. 32 is both
// `icon_16x16@2x.png` and `icon_32x32.png`) — iconutil dedupes internally.
const APPLE_ICONSET = [
  ['icon_16x16.png',      16],
  ['icon_16x16@2x.png',   32],
  ['icon_32x32.png',      32],
  ['icon_32x32@2x.png',   64],
  ['icon_128x128.png',    128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png',    256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png',    512],
  ['icon_512x512@2x.png', 1024],
];

// Unique sizes we keep around in resources/icons/ for direct runtime use.
const STANDALONE_SIZES = [16, 32, 64, 128, 256, 512, 1024];

function ensureTool(name, installHint) {
  // `which` is more reliable than calling the tool with -h/--help — iconutil
  // doesn't accept either flag (returns non-zero on unknown args), which
  // would make a permission/help-flag check falsely report "not installed".
  try {
    execFileSync('which', [name], { stdio: 'ignore' });
  } catch (_err) {
    console.error(`[generate-icons] ${name} not found on PATH. ${installHint}`);
    process.exit(1);
  }
}

function resampleLanczos(srcPath, dstPath, size) {
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', srcPath,
    '-vf', `scale=${size}:${size}:flags=lanczos`,
    '-frames:v', '1',
    dstPath,
  ], { stdio: 'inherit' });
}

function buildIconset(srcPng) {
  // iconutil requires the source directory name to end with `.iconset`;
  // anything else is rejected with a non-helpful exit code 1. Materialise
  // the temp dir with the right suffix.
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pac-iconset-'));
  const iconsetDir = path.join(parent, 'pac.iconset');
  fs.mkdirSync(iconsetDir, { recursive: true });
  // Reuse any size we resample more than once to halve ffmpeg invocations.
  const cache = new Map();
  for (const [filename, size] of APPLE_ICONSET) {
    let cached = cache.get(size);
    if (!cached) {
      cached = path.join(iconsetDir, `__cache_${size}.png`);
      resampleLanczos(srcPng, cached, size);
      cache.set(size, cached);
    }
    fs.copyFileSync(cached, path.join(iconsetDir, filename));
  }
  // Strip the cache files before handing the dir to iconutil so it doesn't
  // see entries with non-Apple filenames.
  for (const cachedPath of cache.values()) {
    fs.unlinkSync(cachedPath);
  }
  return iconsetDir;
}

function buildIcns(iconsetDir) {
  // iconutil writes the .icns next to the .iconset dir by default; we point
  // it at the final OUT_DIR location explicitly.
  execFileSync('iconutil', [
    '-c', 'icns',
    '-o', ICNS_PATH,
    iconsetDir,
  ], { stdio: 'inherit' });
}

function writeStandaloneSizes(srcPng) {
  for (const size of STANDALONE_SIZES) {
    const dst = path.join(OUT_DIR, `icon-${size}.png`);
    if (size === 1024) {
      // Already written by generate-dock-icon.js; skip the redundant resample.
      continue;
    }
    resampleLanczos(srcPng, dst, size);
  }
}

function rmrf(dir) {
  // Node 14+ has fs.rmSync; this version of Electron's bundled Node has it.
  fs.rmSync(dir, { recursive: true, force: true });
}

function main() {
  // Step 1 — compose the master squircle.
  console.log('[generate-icons] composing master squircle…');
  execFileSync(process.execPath, [path.join(__dirname, 'generate-dock-icon.cjs')], { stdio: 'inherit' });

  ensureTool('ffmpeg', 'Install via `brew install ffmpeg`.');
  ensureTool('iconutil', '`iconutil` ships with macOS Developer Tools. Run `xcode-select --install`.');

  // Step 2 — standalone sized PNGs for runtime use.
  console.log('[generate-icons] resampling standalone sized PNGs…');
  writeStandaloneSizes(BASE_PNG);

  // Step 3 — Apple .iconset + iconutil.
  console.log('[generate-icons] building .iconset and .icns…');
  const iconsetDir = buildIconset(BASE_PNG);
  try {
    buildIcns(iconsetDir);
  } finally {
    // Clean up the *parent* temp dir we made (one level above .iconset).
    rmrf(path.dirname(iconsetDir));
  }

  // Summary.
  const sizes = fs.readdirSync(OUT_DIR)
    .filter((f) => f.endsWith('.png') || f.endsWith('.icns'))
    .map((f) => {
      const s = fs.statSync(path.join(OUT_DIR, f));
      return `  ${f.padEnd(20)} ${s.size.toString().padStart(8)} bytes`;
    })
    .join('\n');
  console.log(`[generate-icons] done.\n${sizes}`);
}

if (require.main === module) main();
