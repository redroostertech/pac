# Claude.md

Guidance for agents contributing to **PAC** (the Electron desktop app, package name `pac`, formerly `lana-companion`) for meeting capture, transcription review, and AI-drafted Jira/Confluence artifacts.

## Scope

PAC is intentionally **thin**. It owns:

- Electron shell (`electron/`) - main process, preload, IPC, OS integration (capture, file system, secure storage).
- Renderer UI (`src/`) - React + Tailwind, routes, view components.
- Local-only state (capture buffers, in-progress upload queues).

It does **not** own:

- Business rules, validation, authorization - those live in **`LANA-AI/@meet`** (the backend optional app).
- Schema, migrations, transcription, persistence - `LANA-AI/@meet` plus shared Core primitives.
- Connector logic (Jira, Confluence) - those live under `LANA-AI/connectors-storage/` and `LANA-AI/@automation`.

When in doubt about whether a piece of logic belongs in PAC or `@meet`, default to **`@meet`**. PAC should be replaceable; the backend should remain the system of record.

## Stack

- Electron 32, contextIsolation enabled, sandbox off (we need ScreenCaptureKit IPC bridges).
- Vite 5 + `vite-plugin-electron/simple` for one-process dev.
- React 18, React Router (HashRouter - file-based loads inside Electron).
- Tailwind CSS 3, design tokens in `tailwind.config.js` under `theme.extend.colors`.
- TypeScript strict mode.

## Conventions

- **No Lex.** This app intentionally uses a fresh React + Tailwind UI to avoid coupling to `lana-ai-client/src/js/lex/`.
- **HTTP via `src/lib/api.ts`** - never call `fetch` directly from components.
- **Auth token** lives in Electron's `safeStorage` (Task #5) - never localStorage, never plain disk files.
- **Capture flows** go through preload IPC - never `getDisplayMedia` directly from the renderer without main-process consent gating (Task #6).
- **localStorage keys** are prefixed `pac:` (colon variant) or `pac.` (dot variant). A one-shot migration shim (`src/lib/migrateLocalStoragePrefix.ts`) rewrites legacy `lana-companion:` / `lana-companion.` keys on first launch; guarded by sentinel `pac:_prefix_migrated_v1`.
- **Custom DOM events** use the same `pac:` prefix (`pac:new-recording`, `pac:switch-right-tab`).
- One file per route component under `src/<feature>/`.

## Companion bridge to lana-ai-client

PAC can borrow an active Lana session from a running `lana-ai-client` over a loopback HTTP bridge (`127.0.0.1:7890`). The bridge handshake uses the literal app identifier `lana-companion` as a stable wire token (see `electron/handlers/auth-handler.ts` and `lana-ai-client/electron-bridge.js`). Do not rename this identifier or the `lana-ai-client` allowlist will reject PAC's token requests.

## Phase status

- **Phase 1 (current):** capture + transcription end-to-end. Tasks #4-#8.
- **Phase 2:** consume `meeting-companion` agent artifacts from `@agents`.
- **Phase 3-4:** Jira / Confluence approval inbox UI.

## Verification

```bash
npm run typecheck
npm run dev      # opens the Electron window with HMR
npm run build    # type-check + vite build + electron bundle
```

For backend contract checks, follow `LANA-AI/CLAUDE.md` - use `curl` plus `LANA-AI/scripts/dev/get-token.sh` against the running Core API.
