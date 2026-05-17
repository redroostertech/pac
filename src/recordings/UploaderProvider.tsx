import { createContext, useContext, type ReactNode } from 'react';
import { useUploader, type UseUploaderApi } from './useUploader';

const UploaderContext = createContext<UseUploaderApi | null>(null);

/**
 * Hoists the singleton `useUploader()` instance to the app shell so the
 * upload state machine survives unmounts of route-level consumers (e.g.
 * navigating from RecordingsList into RecordingDetail mid-recording).
 *
 * Mirrors RecorderProvider exactly: createContext + Provider + named hook
 * + useContext guard. There is one uploader per app instance — co-located
 * with the recorder above the route tree so the recorder→uploader bridge
 * in RecordingsList can survive remounts without losing in-flight chunks.
 *
 * The hook's API surface (`useUploader()` return shape) is unchanged;
 * `useUploaderContext()` returns the same `UseUploaderApi` value.
 */
export function UploaderProvider({ children }: { children: ReactNode }) {
  const uploader = useUploader();
  return (
    <UploaderContext.Provider value={uploader}>
      {children}
    </UploaderContext.Provider>
  );
}

export function useUploaderContext(): UseUploaderApi {
  const ctx = useContext(UploaderContext);
  if (!ctx) {
    throw new Error('useUploaderContext must be used within <UploaderProvider>');
  }
  return ctx;
}
