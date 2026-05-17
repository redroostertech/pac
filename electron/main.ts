import { app, BrowserWindow, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './handlers/auth-handler';
import './handlers/capture-handler';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL'];
const RENDERER_DIST = path.join(__dirname, '../dist');
// macOS-friendly dock icon: 1024×1024 Apple squircle (superellipse n=5)
// composed by `npm run generate:icons` (see scripts/generate-icons.cjs).
// The pipeline cascades to sized PNGs (16/32/64/128/256/512) and a real
// multi-resolution `icon.icns` in the same directory; packaged builds will
// consume the .icns, dev mode uses this 1024 PNG for app.dock.setIcon.
const APP_ICON_PATH = path.join(__dirname, '..', 'resources', 'icons', 'icon-1024.png');

// Apply the user-visible app name as early as possible so dock / About menu
// reflect "PAC" rather than the package.json `name` fallback.
app.setName('PAC');

let mainWindow: BrowserWindow | null = null;

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0b0d12',
    title: 'PAC',
    icon: APP_ICON_PATH,
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      // Preload is emitted as CJS (.cjs) by vite.config.ts so `require('electron')`
      // works in preload context regardless of package.json "type": "module".
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    void mainWindow.loadFile(path.join(RENDERER_DIST, 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

void app.whenReady().then(() => {
  // Display-media (screen + system audio) request handler is registered in Task #6
  // when the capture pipeline lands.

  // macOS dock icon — `app.dock` is undefined on Windows/Linux, and
  // `setIcon` accepts a path or NativeImage. Best-effort: if the asset is
  // missing in some dev configuration we silently skip so the app still boots.
  if (process.platform === 'darwin' && app.dock) {
    try {
      app.dock.setIcon(APP_ICON_PATH);
    } catch {
      // intentionally ignored
    }
  }

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
