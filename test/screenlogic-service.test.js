'use strict';

const ScreenLogic = require('node-screenlogic');
const service = require('../src/screenlogic-service');

const dummyUnit = {
  address: '192.168.1.100',
  port: 10000,
  gatewayName: 'Local Test Unit',
  type: 2,
  gatewayType: 1,
  gatewaySubtype: 1,
};

// Record FindUnits.close() calls while still closing the real socket, so a
// second close of the same finder throws as it would in the app.
function trackFinderCloses() {
  const realClose = ScreenLogic.FindUnits.prototype.close;
  const closed = [];
  jest.spyOn(ScreenLogic.FindUnits.prototype, 'close').mockImplementation(function close() {
    closed.push(this);
    return realClose.call(this);
  });
  return closed;
}

// Make FindUnits.searchAsync() wait until the test resolves it.
function controlSearches() {
  const searches = [];
  jest.spyOn(ScreenLogic.FindUnits.prototype, 'searchAsync').mockImplementation(function searchAsync() {
    return new Promise((resolve) => searches.push({ finder: this, resolve }));
  });
  return searches;
}

describe('screenlogic service wrapper', () => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await service.closeFinder().catch(() => {});
    await service.close().catch(() => {});
    await service.closeRemoteLogin().catch(() => {});
  });

  test('findLocalUnits calls FindUnits.searchAsync', async () => {
    const searchSpy = jest.spyOn(ScreenLogic.FindUnits.prototype, 'searchAsync').mockResolvedValue([dummyUnit]);
    const result = await service.findLocalUnits(2500);
    expect(searchSpy).toHaveBeenCalledWith(2500);
    expect(result).toEqual([dummyUnit]);
  });

  test('getBroadcastAddresses computes directed broadcast addresses', () => {
    const result = service.getBroadcastAddresses({
      en0: [{ family: 'IPv4', internal: false, address: '10.168.10.160', netmask: '255.255.255.0' }],
      en1: [{ family: 'IPv4', internal: false, address: '172.16.5.4', netmask: '255.255.0.0' }],
      lo0: [{ family: 'IPv4', internal: true, address: '127.0.0.1', netmask: '255.0.0.0' }],
      en2: [{ family: 'IPv6', internal: false, address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::' }],
    });
    expect(result).toEqual(['10.168.10.255', '172.16.255.255']);
  });

  test('findLocalUnits broadcasts to limited and directed broadcast addresses', async () => {
    const send = jest.fn();
    jest.spyOn(ScreenLogic.FindUnits.prototype, 'searchAsync').mockImplementation(function () {
      this.finder.send = send;
      this.sendServerBroadcast();
      return Promise.resolve([]);
    });

    await service.findLocalUnits(1);

    const targets = send.mock.calls.map((call) => call[4]);
    expect(targets).toContain('255.255.255.255');
    expect(targets.length).toBeGreaterThan(1);
    expect(send.mock.calls[0].slice(0, 4)).toEqual([expect.any(Buffer), 0, 8, 1444]);
  });

  test('overlapping discoveries each close their own finder', async () => {
    const searches = controlSearches();
    const closed = trackFinderCloses();

    const first = service.findLocalUnits(1000);
    const second = service.findLocalUnits(1000);
    expect(searches).toHaveLength(2);

    searches[0].resolve([]);
    await first;
    expect(closed).toEqual([searches[0].finder]);

    searches[1].resolve([]);
    await second;
    expect(closed).toEqual([searches[0].finder, searches[1].finder]);
  });

  test('closeFinder during a search closes that finder exactly once', async () => {
    const searches = controlSearches();
    const closed = trackFinderCloses();

    const search = service.findLocalUnits(1000);
    await expect(service.closeFinder()).resolves.toBe(true);
    searches[0].resolve([]);
    await search;

    expect(closed).toEqual([searches[0].finder]);
    await expect(service.closeFinder()).resolves.toBe(false);
  });

  test('closeFinder returns false after auto-closing finder', async () => {
    const closeSpy = jest.spyOn(ScreenLogic.FindUnits.prototype, 'close');
    await service.findLocalUnits(1);
    const result = await service.closeFinder();
    expect(result).toBe(false);
    expect(closeSpy).toHaveBeenCalled();
  });

  test('remoteLogin and closeRemoteLogin call RemoteLogin methods', async () => {
    const connectSpy = jest.spyOn(ScreenLogic.RemoteLogin.prototype, 'connectAsync').mockResolvedValue({ ipAddr: '1.2.3.4' });
    const closeSpy = jest.spyOn(ScreenLogic.RemoteLogin.prototype, 'closeAsync').mockResolvedValue(true);
    const remote = await service.remoteLogin('Pentair: 00-00-00');
    expect(connectSpy).toHaveBeenCalled();
    expect(remote.ipAddr).toBe('1.2.3.4');
    const closed = await service.closeRemoteLogin();
    expect(closeSpy).toHaveBeenCalled();
    expect(closed).toBe(true);
  });

  test('initWithUnit initializes unit connection', async () => {
    const initUnitSpy = jest.spyOn(ScreenLogic.screenlogic, 'initUnit');
    await expect(service.initWithUnit(dummyUnit)).resolves.toBe(true);
    expect(initUnitSpy).toHaveBeenCalledWith(dummyUnit);
  });

  test('initWithUnit rejects a unit without an address', async () => {
    await expect(service.initWithUnit({ port: 80 })).rejects.toThrow('A valid local unit is required');
  });

  test('initWithUnit closes any existing connection before initializing', async () => {
    const order = [];
    jest.spyOn(ScreenLogic.screenlogic, 'closeAsync').mockImplementation(async () => {
      order.push('close');
      return true;
    });
    jest.spyOn(ScreenLogic.screenlogic, 'initUnit').mockImplementation(() => {
      order.push('init');
    });
    await service.initWithUnit(dummyUnit);
    expect(order).toEqual(['close', 'init']);
  });

  test('initConnection initializes explicit connection settings', async () => {
    const initSpy = jest.spyOn(ScreenLogic.screenlogic, 'init');
    await expect(service.initConnection('Test', '192.168.1.100', 10000, 'secret', 11)).resolves.toBe(true);
    expect(initSpy).toHaveBeenCalledWith('Test', '192.168.1.100', 10000, 'secret', 11);
  });

  test.each([
    ['connect', 'connectAsync', []],
    ['close', 'closeAsync', []],
    ['addClient', 'addClientAsync', [123, 456]],
    ['removeClient', 'removeClientAsync', [123, 456]],
    ['getVersion', 'getVersionAsync', [789]],
    ['pingServer', 'pingServerAsync', [789]],
    ['reconnect', 'reconnectAsync', []],
    ['getSystemTime', 'equipment.getSystemTimeAsync', [0]],
    ['setSystemTime', 'equipment.setSystemTimeAsync', [new Date(), true, 0]],
    ['getWeatherForecast', 'equipment.getWeatherForecastAsync', [0]],
    ['getHistoryData', 'equipment.getHistoryDataAsync', [new Date(), new Date(), 0]],
    ['getAllCircuitNames', 'equipment.getAllCircuitNamesAsync', [0]],
    ['getNCircuitNames', 'equipment.getNCircuitNamesAsync', [0]],
    ['getCircuitNames', 'equipment.getCircuitNamesAsync', [10, 0]],
    ['getCircuitDefinitions', 'equipment.getCircuitDefinitionsAsync', [0]],
    ['getEquipmentConfiguration', 'equipment.getEquipmentConfigurationAsync', [0]],
    ['getEquipmentState', 'equipment.getEquipmentStateAsync', [0]],
    ['getCustomNames', 'equipment.getCustomNamesAsync', [0]],
    ['setCustomName', 'equipment.setCustomNameAsync', [1, 'Spa', 0]],
    ['cancelDelay', 'equipment.cancelDelayAsync', [0]],
    ['getControllerConfig', 'equipment.getControllerConfigAsync', [0]],
    ['sendLightCommand', 'circuits.sendLightCommandAsync', [1, 0]],
    ['setCircuitRuntimeById', 'circuits.setCircuitRuntimebyIdAsync', [2, 30, 0]],
    ['setCircuit', 'circuits.setCircuitAsync', [2, 1, 3, 0, false, 0, 0]],
    ['setCircuitState', 'circuits.setCircuitStateAsync', [2, true, 0]],
    ['setSetPoint', 'bodies.setSetPointAsync', [0, 82, 0]],
    ['setCoolSetPoint', 'bodies.setCoolSetPointAsync', [0, 72, 0]],
    ['setHeatMode', 'bodies.setHeatModeAsync', [0, 3, 0]],
    ['setPumpSpeed', 'pump.setPumpSpeedAsync', [1, 2, 1500, true, 0]],
    ['getPumpStatus', 'pump.getPumpStatusAsync', [1, 0]],
    ['setScheduleEventById', 'schedule.setScheduleEventByIdAsync', [1, 2, 100, 200, 127, 0, 0, 80, 0]],
    ['addNewScheduleEvent', 'schedule.addNewScheduleEventAsync', [0, 0]],
    ['deleteScheduleEventById', 'schedule.deleteScheduleEventByIdAsync', [1, 0]],
    ['getScheduleData', 'schedule.getScheduleDataAsync', [0, 0]],
    ['getChemHistoryData', 'chem.getChemHistoryDataAsync', [new Date(), new Date(), 0]],
    ['getChemicalData', 'chem.getChemicalDataAsync', [0]],
    ['getIntellichlorConfig', 'chlor.getIntellichlorConfigAsync', [0]],
    ['setIntellichlorOutput', 'chlor.setIntellichlorOutputAsync', [10, 10, 0]],
    ['setIntellichlorIsActive', 'chlor.setIntellichlorIsActiveAsync', [true, 0]],
  ])('wrapper %s forwards to screenlogic.%s', async (wrapperName, target, args) => {
    const segments = target.split('.');
    let spyTarget = ScreenLogic.screenlogic;
    let methodName = target;

    if (segments.length > 1) {
      methodName = segments.pop();
      spyTarget = segments.reduce((current, segment) => current[segment], ScreenLogic.screenlogic);
    }

    const spy = jest.spyOn(spyTarget, methodName).mockResolvedValue('ok');
    const result = await service[wrapperName](...args);
    expect(spy).toHaveBeenCalledWith(...args);
    expect(result).toBe('ok');
  });

  describe('shutdown', () => {
    test('unregisters the client, then closes the connection', async () => {
      const order = [];
      jest.spyOn(ScreenLogic.screenlogic, 'addClientAsync').mockResolvedValue({});
      jest.spyOn(ScreenLogic.screenlogic, 'removeClientAsync').mockImplementation(async () => {
        order.push('removeClient');
      });
      jest.spyOn(ScreenLogic.screenlogic, 'closeAsync').mockImplementation(async () => {
        order.push('close');
        return true;
      });

      await service.addClient();
      await service.shutdown();
      expect(order).toEqual(['removeClient', 'close']);
    });

    test('skips removeClient when no client was registered', async () => {
      const removeSpy = jest.spyOn(ScreenLogic.screenlogic, 'removeClientAsync').mockResolvedValue({});
      const closeSpy = jest.spyOn(ScreenLogic.screenlogic, 'closeAsync').mockResolvedValue(true);

      await service.shutdown();
      expect(removeSpy).not.toHaveBeenCalled();
      expect(closeSpy).toHaveBeenCalled();
    });

    test('still closes the connection if removeClient fails', async () => {
      jest.spyOn(ScreenLogic.screenlogic, 'addClientAsync').mockResolvedValue({});
      jest.spyOn(ScreenLogic.screenlogic, 'removeClientAsync').mockRejectedValue(new Error('timed out'));
      const closeSpy = jest.spyOn(ScreenLogic.screenlogic, 'closeAsync').mockResolvedValue(true);

      await service.addClient();
      await service.shutdown();
      expect(closeSpy).toHaveBeenCalled();
    });

    test('gives up after the timeout when the controller does not answer', async () => {
      jest.spyOn(ScreenLogic.screenlogic, 'addClientAsync').mockResolvedValue({});
      jest.spyOn(ScreenLogic.screenlogic, 'removeClientAsync').mockReturnValue(new Promise(() => {}));

      await service.addClient();
      const started = Date.now();
      await service.shutdown(50);
      expect(Date.now() - started).toBeLessThan(1000);
    });
  });

  describe('equipment state subscription', () => {
    test('subscribers receive equipmentState events until they unsubscribe', () => {
      const callback = jest.fn();
      service.subscribeEquipmentState(callback);

      ScreenLogic.screenlogic.emit('equipmentState', { airTemp: 80 });
      expect(callback).toHaveBeenCalledWith({ airTemp: 80 });

      service.unsubscribeEquipmentState(callback);
      ScreenLogic.screenlogic.emit('equipmentState', { airTemp: 81 });
      expect(callback).toHaveBeenCalledTimes(1);
    });

    test('attaches one listener to the unit however many subscribers there are', () => {
      const first = jest.fn();
      const second = jest.fn();
      service.subscribeEquipmentState(first);
      const count = ScreenLogic.screenlogic.listenerCount('equipmentState');
      service.subscribeEquipmentState(second);
      expect(ScreenLogic.screenlogic.listenerCount('equipmentState')).toBe(count);

      service.unsubscribeEquipmentState(first);
      service.unsubscribeEquipmentState(second);
    });

    test('subscribers keep receiving updates after a reconnect', async () => {
      const callback = jest.fn();
      service.subscribeEquipmentState(callback);

      // node-screenlogic's closeAsync() removes every listener on the unit.
      ScreenLogic.screenlogic.removeAllListeners('equipmentState');
      jest.spyOn(ScreenLogic.screenlogic, 'connectAsync').mockResolvedValue(true);
      await service.connect();

      ScreenLogic.screenlogic.emit('equipmentState', { airTemp: 82 });
      expect(callback).toHaveBeenCalledWith({ airTemp: 82 });
      service.unsubscribeEquipmentState(callback);
    });

    test('a throwing subscriber does not stop other listeners', () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const failing = jest.fn(() => {
        throw new Error('boom');
      });
      const other = jest.fn();
      service.subscribeEquipmentState(failing);
      service.subscribeEquipmentState(other);
      // Like the resolver a pending getEquipmentState() call registers.
      const pendingRequest = jest.fn();
      ScreenLogic.screenlogic.once('equipmentState', pendingRequest);

      ScreenLogic.screenlogic.emit('equipmentState', { airTemp: 83 });
      expect(other).toHaveBeenCalled();
      expect(pendingRequest).toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalled();

      service.unsubscribeEquipmentState(failing);
      service.unsubscribeEquipmentState(other);
    });
  });
});
