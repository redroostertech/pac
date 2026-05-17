#!/usr/bin/env node
//
// generate-dock-icon.js
//
// Composes the 1024×1024 PAC dock icon as a true Apple squircle:
//
//   - White canvas (matches Teams / Outlook style — visible on dark and light
//     desktop wallpapers alike, lets macOS apply its own shadow underneath).
//   - Continuous-curvature superellipse mask, |x/a|^5 + |y/b|^5 ≤ 1. n=5 is
//     the canonical iOS/macOS app-icon curve; cleaner corners than a
//     rounded-rect, smoother than a circle. ffmpeg's geq filter evaluates
//     the analytic formula per-pixel, so there's no polygonisation step
//     (which would be indistinguishable from the analytic curve anyway).
//   - 100 px inset from canvas edge to squircle edge, matching Apple's
//     Big Sur icon grid breathing-room recommendation.
//   - PAC mark (black + orange webcam) centered, scaled to 55% of canvas
//     (≈ 563 px). The mark keeps its source colours — the white squircle is
//     the brand frame, not a neutral background.
//
// Output: resources/icons/icon-1024.png
//
// Dependencies: ffmpeg (already required by the workspace; see @meet preflight).
// Run via: `npm run generate:dock-icon`

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const SOURCE_MARK = path.join(REPO_ROOT, 'public', 'pac-icon-light.png');
const OUT_DIR = path.join(REPO_ROOT, 'resources', 'icons');
const OUT_PATH = path.join(OUT_DIR, 'icon-1024.png');

// Canvas + squircle geometry.
const CANVAS_SIZE = 1024;
const INSET = 100;                              // breathing room outside squircle
const HALF_AXIS = (CANVAS_SIZE - 2 * INSET) / 2; // 412 → squircle bounding box 824×824
const CENTER = CANVAS_SIZE / 2;                  // 512
const MARK_SIZE = Math.round(CANVAS_SIZE * 0.55); // 563 → mark side length, centered

function ensureFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' });
  } catch (_err) {
    console.error('[generate-dock-icon] ffmpeg not found on PATH. Install via `brew install ffmpeg`.');
    process.exit(1);
  }
}

function ensureSourceMark() {
  if (!fs.existsSync(SOURCE_MARK)) {
    console.error(`[generate-dock-icon] source mark not found: ${SOURCE_MARK}`);
    process.exit(1);
  }
}

function buildSquircle() {
  // The filter chain:
  //   1. Lavfi input: solid white 1024×1024 frame (1 frame, 25 ms duration).
  //   2. Scale the source PAC mark to MARK_SIZE while preserving aspect.
  //   3. Overlay it centered on the white canvas.
  //   4. Switch to RGBA so we can write alpha.
  //   5. `geq` mask: alpha=255 when |X-512|^5/412^5 + |Y-512|^5/412^5 ≤ 1,
  //      else alpha=0. Keeps RGB unchanged.
  // ffmpeg's geq filter requires literal commas inside expressions to be
  // escaped — the `\,` sequences below survive the shell + filter parser.
  const filter = [
    `[1:v]scale=${MARK_SIZE}:${MARK_SIZE}:force_original_aspect_ratio=decrease`,
    `[icon];[0:v][icon]overlay=(W-w)/2:(H-h)/2:format=auto[composed];`,
    `[composed]format=rgba,geq=`,
    `r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':`,
    `a='if(lte(pow(abs(X-${CENTER})/${HALF_AXIS}\\,5)+pow(abs(Y-${CENTER})/${HALF_AXIS}\\,5)\\,1)\\,255\\,0)'`,
    `[v]`,
  ].join('');

  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=white:size=${CANVAS_SIZE}x${CANVAS_SIZE}:duration=0.04`,
    '-i', SOURCE_MARK,
    '-filter_complex', filter,
    '-map', '[v]',
    '-frames:v', '1',
    OUT_PATH,
  ];

  execFileSync('ffmpeg', args, { stdio: 'inherit' });
}

function main() {
  ensureFfmpeg();
  ensureSourceMark();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  buildSquircle();
  const stat = fs.statSync(OUT_PATH);
  console.log(`[generate-dock-icon] wrote ${OUT_PATH} (${stat.size} bytes)`);
}

if (require.main === module) main();

module.exports = { OUT_PATH, CANVAS_SIZE };
