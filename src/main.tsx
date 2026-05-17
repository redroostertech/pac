import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider } from './auth/AuthProvider';
import { RecorderProvider } from './capture/RecorderProvider';
import { UploaderProvider } from './recordings/UploaderProvider';
import { ThemeProvider } from './theme/ThemeProvider';
import { migrateLocalStoragePrefixes } from './lib/migrateLocalStoragePrefix';
import './index.css';

// One-shot prefix migration (lana-companion: → pac:, lana-companion. → pac.).
// MUST run before any provider mounts so ThemeProvider, the right-panel tab
// persistence, per-recording active thread, and player preferences all read
// from the new keys on first paint. Idempotent — guarded by a sentinel.
migrateLocalStoragePrefixes();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider>
      <HashRouter>
        <AuthProvider>
          <RecorderProvider>
            <UploaderProvider>
              <App />
            </UploaderProvider>
          </RecorderProvider>
        </AuthProvider>
      </HashRouter>
    </ThemeProvider>
  </React.StrictMode>,
);
