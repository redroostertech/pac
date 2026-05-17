// Owned by Task #6 (capture pipeline). Task #5 must not edit this file.
//
// Renderer-facing IPC surface for capture. Exposed on `window.lana.capture`
// via preload.ts. The MediaRecorder + getDisplayMedia/getUserMedia code
// itself runs in the renderer (`src/capture/useRecorder.ts`); this bridge
// only exposes the bits that *must* live in the main process.

import { ipcRenderer } from 'electron';

export interface ScreenSourceSummary {
  id: string;
  name: string;
  thumbnailDataUrl: string;
  display_id: string;
}

export interface CapturePlatformInfo {
  platform: NodeJS.Platform;
  systemPickerAvailable: boolean;
  systemAudioSupported: boolean;
}

export const captureBridge = {
  /**
   * Enumerate available screen / window sources via Electron's
   * `desktopCapturer`. Used as a fallback when the OS system picker isn't
   * available, or to render thumbnails in an in-app picker.
   */
  listScreenSources(): Promise<ScreenSourceSummary[]> {
    return ipcRenderer.invoke('capture:list-screen-sources') as Promise<
      ScreenSourceSummary[]
    >;
  },

  /**
   * Probe the host platform so the renderer can decide between the macOS
   * system picker, the Windows loopback path, or a mic-only fallback.
   */
  getPlatformInfo(): Promise<CapturePlatformInfo> {
    return ipcRenderer.invoke('capture:get-platform-info') as Promise<
      CapturePlatformInfo
    >;
  },
} as const;

export type CaptureBridge = typeof captureBridge;
