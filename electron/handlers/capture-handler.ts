// Owned by Task #6 (capture pipeline). Task #5 must not edit this file.
//
// Wires up the screen + system-audio capture surface for the renderer:
//   - `session.setDisplayMediaRequestHandler` so `getDisplayMedia()` calls from
//     the renderer succeed. On macOS we ask Electron to use the OS system picker
//     (ScreenCaptureKit), which is the only path that yields *system audio*
//     alongside the screen stream.
//   - Legacy fallback: `capture:list-screen-sources` returns `desktopCapturer`
//     sources for renderers/platforms that can't use the system picker (Linux,
//     and as a manual override path on Windows where loopback audio support is
//     spotty).
//
// The renderer drives the actual MediaRecorder lifecycle — main only gates the
// OS-level capture request.

import { app, desktopCapturer, ipcMain, session } from 'electron';

export interface ScreenSourceSummary {
  id: string;
  name: string;
  thumbnailDataUrl: string;
  display_id: string;
}

const isMac = process.platform === 'darwin';

void app.whenReady().then(() => {
  // Electron 30+: passing `useSystemPicker: true` tells Electron to use the
  // native macOS picker (ScreenCaptureKit) when available. In that mode we
  // call the callback with NO arguments — Electron will let the OS prompt the
  // user and select the source + audio track itself.
  //
  // On platforms without the system picker (Windows / Linux / older macOS),
  // we fall back to picking the primary screen via `desktopCapturer` so the
  // renderer still gets a working `getDisplayMedia()` result.
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      if (isMac) {
        // System picker path — Electron + ScreenCaptureKit owns the prompt and
        // (critically) can supply system audio along with the screen track.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (callback as any)();
        return;
      }

      // Non-mac fallback: hand back the first available screen source.
      void desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          const primary = sources[0];
          if (!primary) {
            // No source available — the renderer will see an aborted request.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (callback as any)();
            return;
          }
          // Loopback audio: 'loopback' works on Windows; on Linux it is
          // typically unsupported and the renderer must capture mic only.
          if (process.platform === 'win32') {
            callback({ video: primary, audio: 'loopback' });
          } else {
            callback({ video: primary });
          }
        })
        .catch((err) => {
          // eslint-disable-next-line no-console
          console.warn('[capture-handler] desktopCapturer.getSources failed', err);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (callback as any)();
        });
    },
    { useSystemPicker: true },
  );
});

// Renderer-callable: enumerate screen sources for a custom in-app picker.
// Used as a fallback when `getDisplayMedia()` isn't viable on the host
// platform, or for surfacing thumbnails in the consent flow.
ipcMain.handle(
  'capture:list-screen-sources',
  async (): Promise<ScreenSourceSummary[]> => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 200 },
    });
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      thumbnailDataUrl: s.thumbnail.toDataURL(),
      display_id: s.display_id,
    }));
  },
);

// Renderer-callable: cheap platform probe so the renderer can decide which
// capture path to take (system picker vs in-app picker vs mic-only).
ipcMain.handle('capture:get-platform-info', () => ({
  platform: process.platform,
  systemPickerAvailable: isMac,
  systemAudioSupported: isMac || process.platform === 'win32',
}));

export {};
