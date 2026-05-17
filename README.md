# PAC (Personal AI Companion)

Standalone Electron desktop app for meeting capture, transcription, and AI-drafted artifacts (Jira tickets, Confluence pages). Sibling to `LANA-AI/` and `lana-ai-client/`; talks to the LANA-AI **`@meet`** optional app over HTTPS.

## Layout

```text
pac/
  electron/                # main process + preload (capture IPC, ScreenCaptureKit)
  src/                     # React + Tailwind renderer
    auth/                  # SSO flow (Task #5)
    capture/               # screen + mic + system audio pipeline (Task #6)
    recordings/            # list + detail UI
    shell/                 # app chrome
    lib/                   # HTTP client, helpers
  index.html
  vite.config.ts
  tailwind.config.js
  tsconfig*.json
  package.json
```

## Prerequisites

- Node.js 20+ (workspace uses 22).
- A running LANA-AI Core API (default `http://localhost:8080`).
- The LANA-AI **`@meet`** app installed and migrated (`lana app:meet install`).

## Develop

```bash
npm install
npm run dev
```

`vite-plugin-electron` builds the main + preload TypeScript and starts the Electron window pointed at the Vite dev server with HMR.

## Build

```bash
npm run build
```

Type-checks the renderer and Electron source, builds the Vite bundle to `dist/`, and the Electron main/preload to `dist-electron/`. Packaging into installers (electron-builder) is not wired in Phase 1.

## Configuration

Set `VITE_API_URL` in `.env.local` to point at a non-default LANA-AI API:

```env
VITE_API_URL=http://localhost:8080
```

## Phase 1 status

- Scaffold (Task #4)
- SSO auth (Task #5)
- Capture pipeline (Task #6)
- Chunked upload + recording UX (Task #7)
- End-to-end smoke (Task #8)

## History

Renamed 2026-05-16 from `lana-companion` to PAC. Package name `pac`, dock/window name `PAC`. localStorage prefixes migrated from `lana-companion:` / `lana-companion.` to `pac:` / `pac.` via a one-shot shim in `src/lib/migrateLocalStoragePrefix.ts` (sentinel key `pac:_prefix_migrated_v1`).
