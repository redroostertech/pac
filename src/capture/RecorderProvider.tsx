import { createContext, useContext, type ReactNode } from 'react';
import { useRecorder, type UseRecorderApi } from './useRecorder';

const RecorderContext = createContext<UseRecorderApi | null>(null);

/**
 * Wraps the app so any component (e.g. the AppShell REC indicator) can
 * subscribe to the singleton recorder. There is intentionally only ever
 * one active recorder per app instance.
 */
export function RecorderProvider({ children }: { children: ReactNode }) {
  const recorder = useRecorder();
  return (
    <RecorderContext.Provider value={recorder}>
      {children}
    </RecorderContext.Provider>
  );
}

export function useRecorderContext(): UseRecorderApi {
  const ctx = useContext(RecorderContext);
  if (!ctx) {
    throw new Error('useRecorderContext must be used within <RecorderProvider>');
  }
  return ctx;
}
