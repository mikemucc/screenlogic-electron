'use strict';

const mockService = {
  findLocalUnits: jest.fn(),
  initWithUnit: jest.fn(),
  connect: jest.fn(),
  addClient: jest.fn(),
  getEquipmentState: jest.fn(),
  setCircuitState: jest.fn(),
  shutdown: jest.fn(),
  subscribeEquipmentState: jest.fn(),
  unsubscribeEquipmentState: jest.fn(),
};

const mockElectron = {
  contextBridge: { exposeInMainWorld: jest.fn() },
  ipcRenderer: { on: jest.fn(), send: jest.fn() },
};

jest.mock('../src/screenlogic-service', () => mockService);
jest.mock('electron', () => mockElectron);

const EXPECTED_API = [
  'discover',
  'initUnit',
  'connect',
  'addClient',
  'getEquipmentConfiguration',
  'getControllerConfig',
  'getEquipmentState',
  'getPumpStatus',
  'setCircuitState',
  'cancelDelay',
  'setSetPoint',
  'setHeatMode',
  'sendLightCommand',
  'onEquipmentStateUpdate',
];

describe('preload bridge', () => {
  let screenlogic;
  let shutdownHandler;

  beforeAll(() => {
    jest.isolateModules(() => {
      require('../preload');
    });
    const [key, api] = mockElectron.contextBridge.exposeInMainWorld.mock.calls[0];
    expect(key).toBe('screenlogic');
    screenlogic = api;
    shutdownHandler = mockElectron.ipcRenderer.on.mock.calls.find(([channel]) => channel === 'screenlogic:shutdown')[1];
  });

  beforeEach(() => {
    Object.values(mockService).forEach((fn) => fn.mockReset());
    mockElectron.ipcRenderer.send.mockReset();
  });

  test('exposes the API through contextBridge, not as a window global', () => {
    expect(mockElectron.contextBridge.exposeInMainWorld).toHaveBeenCalledTimes(1);
    expect(global.window).toBeUndefined();
  });

  test('exposes only the functions the renderer uses', () => {
    expect(Object.keys(screenlogic).sort()).toEqual([...EXPECTED_API].sort());
    for (const name of ['setCircuit', 'setSystemTime', 'deleteScheduleEventById', 'remoteLogin', 'setCustomName']) {
      expect(screenlogic[name]).toBeUndefined();
    }
  });

  test('discovers units through the service', async () => {
    mockService.findLocalUnits.mockResolvedValue(['unit']);
    const result = await screenlogic.discover(2500);
    expect(mockService.findLocalUnits).toHaveBeenCalledWith(2500);
    expect(result).toEqual(['unit']);
  });

  test('initializes and connects through the service', async () => {
    mockService.initWithUnit.mockResolvedValue(true);
    mockService.connect.mockResolvedValue(true);
    await screenlogic.initUnit({ address: '10.0.0.5' });
    await screenlogic.connect();
    expect(mockService.initWithUnit).toHaveBeenCalledWith({ address: '10.0.0.5' });
    expect(mockService.connect).toHaveBeenCalled();
  });

  test('wrappers pass only the arguments they name', async () => {
    await screenlogic.addClient(999, 888);
    expect(mockService.addClient).toHaveBeenCalledWith();

    await screenlogic.setCircuitState(5, 1, 0, 'extra');
    expect(mockService.setCircuitState).toHaveBeenCalledWith(5, 1, 0);
  });

  test('subscribes and unsubscribes equipment state updates', () => {
    const callback = jest.fn();
    const unsubscribe = screenlogic.onEquipmentStateUpdate(callback);

    expect(mockService.subscribeEquipmentState).toHaveBeenCalledWith(expect.any(Function));

    const listener = mockService.subscribeEquipmentState.mock.calls[0][0];
    listener({ airTemp: 82, bodies: [] });
    expect(callback).toHaveBeenCalledWith({ airTemp: 82, bodies: [] });

    unsubscribe();
    expect(mockService.unsubscribeEquipmentState).toHaveBeenCalledWith(listener);
  });

  test('shuts the connection down when main asks, then replies', async () => {
    mockService.shutdown.mockResolvedValue();
    await shutdownHandler();
    expect(mockService.shutdown).toHaveBeenCalled();
    expect(mockElectron.ipcRenderer.send).toHaveBeenCalledWith('screenlogic:shutdown-complete');
  });

  test('replies to main even if shutdown fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockService.shutdown.mockRejectedValue(new Error('socket gone'));
    await shutdownHandler();
    expect(mockElectron.ipcRenderer.send).toHaveBeenCalledWith('screenlogic:shutdown-complete');
    consoleError.mockRestore();
  });
});
