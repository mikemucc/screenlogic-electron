'use strict';

const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');

// How long the window waits for preload.js to close the controller connection.
const SHUTDOWN_TIMEOUT_MS = 2000;

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // The page gets no Node access, only the API preload.js exposes.
      contextIsolation: true,
      nodeIntegration: false,
      // Unsandboxed so preload.js can load node-screenlogic: discovery and the
      // controller connection must run in the renderer process (see README).
      sandbox: false,
    },
  });

  // Only ever show the bundled page. Without this, dropping a link or file on
  // the window would navigate to it.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  closeConnectionBeforeClose(win);
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('closed', () => app.quit());

  if (process.env.NODE_ENV === 'development') {
    win.webContents.on('console-message', (event) => {
      console.log(`[renderer] ${event.message}`);
    });
    win.webContents.openDevTools({ mode: 'detach' });
  }
}

// The controller connection lives in the renderer process, so hold the window
// open until preload.js reports it has disconnected, or the timeout passes.
function closeConnectionBeforeClose(win) {
  let shuttingDown = false;
  win.on('close', (event) => {
    if (shuttingDown) {
      return;
    }
    event.preventDefault();
    shuttingDown = true;

    const finish = () => {
      clearTimeout(timer);
      ipcMain.removeListener('screenlogic:shutdown-complete', onComplete);
      if (!win.isDestroyed()) {
        win.destroy();
      }
    };
    const onComplete = (ipcEvent) => {
      if (ipcEvent.sender === win.webContents) {
        finish();
      }
    };
    const timer = setTimeout(finish, SHUTDOWN_TIMEOUT_MS);
    ipcMain.on('screenlogic:shutdown-complete', onComplete);
    win.webContents.send('screenlogic:shutdown');
  });
}

app.whenReady().then(() => {
  // The app needs no browser permissions (camera, notifications, ...).
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => callback(false));
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
