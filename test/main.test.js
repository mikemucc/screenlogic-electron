'use strict';

const { EventEmitter } = require('events');

function createElectronMock() {
  const windows = [];

  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: jest.fn(),
        send: jest.fn(),
        openDevTools: jest.fn(),
      });
      this.loadFile = jest.fn();
      windows.push(this);
    }

    isDestroyed() {
      return this.destroyed;
    }

    destroy() {
      this.destroyed = true;
      this.emit('closed');
    }

    static getAllWindows() {
      return windows;
    }
  }

  let ready;
  const readyPromise = new Promise((resolve) => {
    ready = resolve;
  });

  return {
    windows,
    ready,
    electron: {
      app: Object.assign(new EventEmitter(), {
        whenReady: () => readyPromise,
        quit: jest.fn(),
      }),
      BrowserWindow,
      ipcMain: new EventEmitter(),
      session: { defaultSession: { setPermissionRequestHandler: jest.fn() } },
    },
  };
}

describe('main process', () => {
  let mock;
  let win;

  beforeEach(async () => {
    jest.resetModules();
    jest.useRealTimers();
    mock = createElectronMock();
    jest.doMock('electron', () => mock.electron);
    require('../main');
    mock.ready();
    await Promise.resolve();
    await Promise.resolve();
    [win] = mock.windows;
  });

  test('opens a window whose page has no Node access', () => {
    expect(win.options.webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
    });
    expect(win.options.webPreferences.preload).toMatch(/preload\.js$/);
  });

  test('blocks navigation away from the bundled page', () => {
    const event = { preventDefault: jest.fn() };
    win.webContents.emit('will-navigate', event, 'file:///Users/someone/Downloads/dropped.html');
    expect(event.preventDefault).toHaveBeenCalled();
  });

  test('denies new windows', () => {
    const handler = win.webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(handler({ url: 'https://example.com' })).toEqual({ action: 'deny' });
  });

  test('denies browser permission requests', () => {
    const handler = mock.electron.session.defaultSession.setPermissionRequestHandler.mock.calls[0][0];
    const callback = jest.fn();
    handler({}, 'media', callback);
    expect(callback).toHaveBeenCalledWith(false);
  });

  test('closes the controller connection before the window closes', () => {
    const closeEvent = { preventDefault: jest.fn() };
    win.emit('close', closeEvent);

    expect(closeEvent.preventDefault).toHaveBeenCalled();
    expect(win.webContents.send).toHaveBeenCalledWith('screenlogic:shutdown');
    expect(win.isDestroyed()).toBe(false);

    mock.electron.ipcMain.emit('screenlogic:shutdown-complete', { sender: win.webContents });
    expect(win.isDestroyed()).toBe(true);
    expect(mock.electron.app.quit).toHaveBeenCalled();
  });

  test('ignores a shutdown reply from another page', () => {
    win.emit('close', { preventDefault: jest.fn() });
    mock.electron.ipcMain.emit('screenlogic:shutdown-complete', { sender: {} });
    expect(win.isDestroyed()).toBe(false);
    mock.electron.ipcMain.emit('screenlogic:shutdown-complete', { sender: win.webContents });
  });

  test('closes anyway if the renderer never replies', () => {
    jest.useFakeTimers();
    win.emit('close', { preventDefault: jest.fn() });
    jest.advanceTimersByTime(2000);
    expect(win.isDestroyed()).toBe(true);
    jest.useRealTimers();
  });
});
