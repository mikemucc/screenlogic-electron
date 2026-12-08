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

  describe('schedules', () => {
    const sched = () => ScreenLogic.screenlogic.schedule;
    const hhmm = (min) => String(Math.floor(min / 60) * 100 + (min % 60)).padStart(4, '0');
    const rawSchedule = (id, overrides = {}) => ({
      scheduleId: id,
      circuitId: 6,
      startTime: '0800',
      stopTime: '1730',
      dayMask: 0x1f,
      flags: 0,
      heatCmd: 4,
      heatSetPoint: 80,
      days: [],
      ...overrides,
    });
    const normalized = (id, runOnce = false) => ({
      id,
      runOnce,
      circuitId: 6,
      start: 480,
      stop: 1050,
      dayMask: 0x1f,
      flags: runOnce ? 1 : 0,
      heatCmd: 4,
      heatSetPoint: 80,
    });
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    async function until(condition) {
      for (let i = 0; i < 50 && !condition(); i++) {
        await flush();
      }
      expect(condition()).toBe(true);
    }

    // A controller that keeps its schedule lists in memory: writes change
    // them, reads return them.
    // Like the real controller, a run-once schedule's stop time is its start
    // plus the circuit's egg timer, whatever stop time was sent.
    function fakeController({ recurring = [], runOnce = [], nextId = 7, eggTimer = 720 } = {}) {
      const lists = { 0: recurring, 1: runOnce };
      const find = (id) => [0, 1].find((type) => lists[type].some((x) => x.scheduleId === id));
      jest.spyOn(sched(), 'getScheduleDataAsync').mockImplementation(async (type) => ({
        senderId: 0,
        data: lists[type].map((x) => ({ ...x })),
      }));
      jest.spyOn(sched(), 'setScheduleEventByIdAsync').mockImplementation(
        async (id, circuitId, start, stop, dayMask, flags, heatCmd, heatSetPoint) => {
          const type = find(id);
          lists[type] = lists[type].map((x) =>
            x.scheduleId === id
              ? {
                  scheduleId: id,
                  circuitId,
                  startTime: hhmm(start),
                  stopTime: hhmm(type === 1 ? (start + eggTimer) % 1440 : stop),
                  dayMask,
                  flags,
                  heatCmd,
                  heatSetPoint,
                  days: [],
                }
              : x
          );
          return { senderId: 0, val: true };
        }
      );
      jest.spyOn(sched(), 'addNewScheduleEventAsync').mockImplementation(async (type) => {
        const id = nextId++;
        lists[type] = [...lists[type], rawSchedule(id, { circuitId: 0, startTime: '0000', stopTime: '0000', dayMask: 0, flags: type })];
        return { senderId: 0, val: id };
      });
      jest.spyOn(sched(), 'deleteScheduleEventByIdAsync').mockImplementation(async (id) => {
        const type = find(id);
        lists[type] = lists[type].filter((x) => x.scheduleId !== id);
        return { senderId: 0, val: true };
      });
      return lists;
    }

    beforeEach(async () => {
      // init creates the unit's schedule methods, which these tests mock.
      await service.initWithUnit(dummyUnit);
      service.scheduleTiming.readBackRetryMs = 0;
    });

    test('listSchedules reads recurring, then run-once, and normalizes both', async () => {
      const replies = [];
      const getSpy = jest
        .spyOn(sched(), 'getScheduleDataAsync')
        .mockImplementation((type) => new Promise((resolve) => replies.push({ type, resolve })));

      const result = service.listSchedules();
      await until(() => replies.length === 1);
      expect(getSpy.mock.calls).toEqual([[0]]);
      await flush();
      expect(replies).toHaveLength(1);

      replies[0].resolve({ data: [rawSchedule(3)] });
      await until(() => replies.length === 2);
      expect(replies[1].type).toBe(1);
      replies[1].resolve({ data: [rawSchedule(4, { flags: 1 })] });

      await expect(result).resolves.toEqual({ recurring: [normalized(3)], runOnce: [normalized(4, true)] });
    });

    test('schedule requests run one at a time', async () => {
      const replies = [];
      jest
        .spyOn(sched(), 'getScheduleDataAsync')
        .mockImplementation((type) => new Promise((resolve) => replies.push({ type, resolve })));
      const deleteSpy = jest.spyOn(sched(), 'deleteScheduleEventByIdAsync').mockResolvedValue({ val: true });

      const listing = service.listSchedules();
      const deleting = service.deleteSchedule(3, false);
      await until(() => replies.length === 1);
      replies[0].resolve({ data: [rawSchedule(3)] });
      await until(() => replies.length === 2);
      expect(deleteSpy).not.toHaveBeenCalled();
      replies[1].resolve({ data: [] });

      await listing;
      await until(() => deleteSpy.mock.calls.length === 1);
      await until(() => replies.length === 3);
      replies[2].resolve({ data: [] });
      await expect(deleting).resolves.toBeUndefined();
    });

    test('a failed request does not block the next one', async () => {
      jest
        .spyOn(sched(), 'getScheduleDataAsync')
        .mockRejectedValueOnce(new Error('time out waiting for schedule data'))
        .mockResolvedValue({ data: [] });

      await expect(service.listSchedules()).rejects.toThrow('time out waiting for schedule data');
      await expect(service.listSchedules()).resolves.toEqual({ recurring: [], runOnce: [] });
    });

    test('saveSchedule sends the set arguments and returns the stored copy', async () => {
      fakeController({ recurring: [rawSchedule(3)] });
      const edited = { ...normalized(3), stop: 1080, flags: 0x4 };

      await expect(service.saveSchedule(edited, false)).resolves.toEqual(edited);
      expect(sched().setScheduleEventByIdAsync).toHaveBeenCalledWith(3, 6, 480, 1080, 0x1f, 0x4, 4, 80);
    });

    test('a write confirmed by scheduleChanged succeeds and its late timeout is swallowed', async () => {
      fakeController({ recurring: [rawSchedule(3)] });
      const realSet = sched().setScheduleEventByIdAsync.getMockImplementation();
      let rejectLate;
      sched().setScheduleEventByIdAsync.mockImplementation((...args) => {
        realSet(...args);
        return new Promise((resolve, reject) => {
          rejectLate = reject;
        });
      });
      const unhandled = jest.fn();
      process.on('unhandledRejection', unhandled);
      const listenersBefore = ScreenLogic.screenlogic.listenerCount('scheduleChanged');

      try {
        const edited = { ...normalized(3), stop: 1080 };
        const saving = service.saveSchedule(edited, false);
        await until(() => rejectLate !== undefined);
        ScreenLogic.screenlogic.emit('scheduleChanged');
        await expect(saving).resolves.toEqual(edited);

        rejectLate(new Error('time out waiting for set schedule response'));
        await flush();
        await flush();
        expect(unhandled).not.toHaveBeenCalled();
        expect(ScreenLogic.screenlogic.listenerCount('scheduleChanged')).toBe(listenersBefore);
      } finally {
        process.removeListener('unhandledRejection', unhandled);
      }
    });

    test('saveSchedule reads back again when the first read is stale', async () => {
      const edited = { ...normalized(3), stop: 1080 };
      jest.spyOn(sched(), 'setScheduleEventByIdAsync').mockResolvedValue({ val: true });
      const getSpy = jest
        .spyOn(sched(), 'getScheduleDataAsync')
        .mockResolvedValueOnce({ data: [rawSchedule(3)] })
        .mockResolvedValueOnce({ data: [rawSchedule(3, { stopTime: '1800' })] });

      await expect(service.saveSchedule(edited, false)).resolves.toEqual(edited);
      expect(getSpy).toHaveBeenCalledTimes(2);
    });

    test('saveSchedule reports a change the controller did not keep', async () => {
      jest.spyOn(sched(), 'setScheduleEventByIdAsync').mockResolvedValue({ val: true });
      const getSpy = jest.spyOn(sched(), 'getScheduleDataAsync').mockResolvedValue({ data: [rawSchedule(3)] });

      await expect(service.saveSchedule({ ...normalized(3), stop: 1080 }, false)).rejects.toThrow(
        "The controller didn't keep the change. Try again."
      );
      expect(getSpy).toHaveBeenCalledTimes(2);
    });

    test('createSchedule accepts the stop time the controller sets for a run-once schedule', async () => {
      const lists = fakeController({ nextId: 2, eggTimer: 720 });
      const fields = { ...normalized(null, true), circuitId: 12, start: 180, stop: 185, dayMask: 0x1 };

      await expect(service.createSchedule(fields, false)).resolves.toEqual({ ...fields, id: 2, stop: 900 });
      expect(sched().deleteScheduleEventByIdAsync).not.toHaveBeenCalled();
      expect(lists[1].map((x) => x.scheduleId)).toEqual([2]);
    });

    // node-screenlogic leaves its reply listener behind when a call times out.
    function timingOutLibraryCall(event) {
      return () =>
        new Promise((resolve, reject) => {
          ScreenLogic.screenlogic.once(event, resolve);
          reject(new Error('time out waiting for a reply'));
        });
    }

    test('a timed-out schedule read leaves no listener behind', async () => {
      const before = ScreenLogic.screenlogic.listenerCount('getScheduleData');
      jest.spyOn(sched(), 'getScheduleDataAsync').mockImplementation(timingOutLibraryCall('getScheduleData'));

      await expect(service.listSchedules()).rejects.toThrow('time out');
      expect(ScreenLogic.screenlogic.listenerCount('getScheduleData')).toBe(before);
    });

    test('a timed-out schedule write leaves no listener behind', async () => {
      fakeController({ recurring: [rawSchedule(3)] });
      const before = ScreenLogic.screenlogic.listenerCount('setScheduleEventById');
      sched().setScheduleEventByIdAsync.mockImplementation(timingOutLibraryCall('setScheduleEventById'));

      await expect(service.saveSchedule({ ...normalized(3), start: 500 }, false)).rejects.toThrow('time out');
      expect(ScreenLogic.screenlogic.listenerCount('setScheduleEventById')).toBe(before);
    });

    // A late reply to an earlier read can answer the next one, which may be
    // for the other kind of schedule.
    test('a schedule list of the other kind is read again', async () => {
      const replies = [[rawSchedule(1)], [rawSchedule(1)], [rawSchedule(5, { flags: 1 })]];
      jest.spyOn(sched(), 'getScheduleDataAsync').mockImplementation(async () => ({ senderId: 0, data: replies.shift() }));

      const lists = await service.listSchedules();
      expect(lists.runOnce.map((x) => x.id)).toEqual([5]);
      expect(sched().getScheduleDataAsync).toHaveBeenCalledTimes(3);
    });

    test('a list that is still of the other kind when read again is taken as it is', async () => {
      jest.spyOn(sched(), 'getScheduleDataAsync').mockImplementation(async () => ({ senderId: 0, data: [rawSchedule(1)] }));

      const lists = await service.listSchedules();
      expect(lists.runOnce.map((x) => x.id)).toEqual([1]);
    });

    test('a write the controller refuses fails at once with the refusal', async () => {
      fakeController({ recurring: [rawSchedule(3)] });
      let sent = false;
      sched().setScheduleEventByIdAsync.mockImplementation(() => {
        sent = true;
        return new Promise(() => {});
      });

      const saving = service.saveSchedule({ ...normalized(3), start: 500 }, false);
      await until(() => sent);
      ScreenLogic.screenlogic.emit('badParameter');
      await expect(saving).rejects.toThrow('The controller refused the change.');
    });

    test('createSchedule finds the new schedule by comparing lists when the add reports no usable id', async () => {
      fakeController({ recurring: [rawSchedule(1)], nextId: 7 });
      const realAdd = sched().addNewScheduleEventAsync.getMockImplementation();
      sched().addNewScheduleEventAsync.mockImplementation(async (type) => {
        await realAdd(type);
        return { senderId: 0, val: 0 };
      });
      const fields = { ...normalized(null), dayMask: 0x7f };

      await expect(service.createSchedule(fields, false)).resolves.toEqual({ ...fields, id: 7 });
    });

    test('createSchedule uses the id from the add acknowledgement', async () => {
      const lists = fakeController({ recurring: [rawSchedule(1)], nextId: 7 });
      const fields = { ...normalized(null), start: 1320, stop: 120, dayMask: 0x7f };

      await expect(service.createSchedule(fields, false)).resolves.toEqual({ ...fields, id: 7 });
      expect(sched().addNewScheduleEventAsync).toHaveBeenCalledWith(0);
      expect(sched().setScheduleEventByIdAsync.mock.calls[0][0]).toBe(7);
      expect(lists[0].map((x) => x.scheduleId)).toEqual([1, 7]);
    });

    test('createSchedule finds the new id by comparing lists when the add is confirmed by scheduleChanged', async () => {
      fakeController({ runOnce: [rawSchedule(1, { flags: 1 }), rawSchedule(2, { flags: 1 })], nextId: 5 });
      const realAdd = sched().addNewScheduleEventAsync.getMockImplementation();
      let added = false;
      sched().addNewScheduleEventAsync.mockImplementation((type) => {
        realAdd(type);
        added = true;
        return new Promise(() => {});
      });
      const fields = { ...normalized(null, true), dayMask: 0x1 };

      const creating = service.createSchedule(fields, false);
      await until(() => added);
      ScreenLogic.screenlogic.emit('scheduleChanged');

      // 480 + the 720-minute egg timer: the stop time the controller sets.
      await expect(creating).resolves.toEqual({ ...fields, id: 5, stop: 1200 });
      expect(sched().addNewScheduleEventAsync).toHaveBeenCalledWith(1);
      expect(sched().setScheduleEventByIdAsync.mock.calls[0][0]).toBe(5);
    });

    test('createSchedule deletes the blank schedule when filling it in fails', async () => {
      const lists = fakeController({ recurring: [rawSchedule(1)], nextId: 7 });
      const failure = new Error('time out waiting for set schedule response');
      sched().setScheduleEventByIdAsync.mockRejectedValue(failure);

      await expect(service.createSchedule(normalized(null), false)).rejects.toBe(failure);
      expect(sched().deleteScheduleEventByIdAsync).toHaveBeenCalledWith(7);
      expect(lists[0].map((x) => x.scheduleId)).toEqual([1]);
    });

    // node-screenlogic times out after 2.5 s even when the controller applied
    // the write, e.g. when it answers with scheduleChanged but this app is not
    // registered for push messages. The read-back decides, not the library.
    const timeout = (what) => new Error(`time out waiting for ${what} response`);

    test('saveSchedule succeeds when the library times out but the controller applied the change', async () => {
      fakeController({ recurring: [rawSchedule(3)] });
      const applySet = sched().setScheduleEventByIdAsync.getMockImplementation();
      sched().setScheduleEventByIdAsync.mockImplementation(async (...args) => {
        await applySet(...args);
        throw timeout('set schedule');
      });
      const edited = { ...normalized(3), stop: 1080 };

      await expect(service.saveSchedule(edited, false)).resolves.toEqual(edited);
    });

    test('saveSchedule reports the library error when the change did not land', async () => {
      fakeController({ recurring: [rawSchedule(3)] });
      sched().setScheduleEventByIdAsync.mockRejectedValue(timeout('set schedule'));

      await expect(service.saveSchedule({ ...normalized(3), stop: 1080 }, false)).rejects.toThrow(
        'time out waiting for set schedule response'
      );
    });

    test('createSchedule fills in a schedule the add created before timing out', async () => {
      const lists = fakeController({ recurring: [rawSchedule(1)], nextId: 7 });
      const applyAdd = sched().addNewScheduleEventAsync.getMockImplementation();
      sched().addNewScheduleEventAsync.mockImplementation(async (type) => {
        await applyAdd(type);
        throw timeout('add new schedule');
      });
      const fields = { ...normalized(null), dayMask: 0x7f };

      await expect(service.createSchedule(fields, false)).resolves.toEqual({ ...fields, id: 7 });
      expect(lists[0].map((x) => x.scheduleId)).toEqual([1, 7]);
      expect(lists[0][1].dayMask).toBe(0x7f);
    });

    test('createSchedule reports the add error when no schedule appeared', async () => {
      const lists = fakeController({ recurring: [rawSchedule(1)] });
      sched().addNewScheduleEventAsync.mockRejectedValue(timeout('add new schedule'));

      await expect(service.createSchedule(normalized(null), false)).rejects.toThrow('time out waiting for add new schedule response');
      expect(sched().setScheduleEventByIdAsync).not.toHaveBeenCalled();
      expect(lists[0].map((x) => x.scheduleId)).toEqual([1]);
    });

    test('createSchedule does not guess when two new schedules appear', async () => {
      const lists = fakeController({ recurring: [rawSchedule(1)], nextId: 7 });
      const applyAdd = sched().addNewScheduleEventAsync.getMockImplementation();
      sched().addNewScheduleEventAsync.mockImplementation(async (type) => {
        await applyAdd(type);
        await applyAdd(type); // another client added one at the same time
        throw timeout('add new schedule');
      });

      await expect(service.createSchedule(normalized(null), false)).rejects.toThrow('A blank schedule may remain on the controller.');
      expect(sched().setScheduleEventByIdAsync).not.toHaveBeenCalled();
      expect(lists[0].map((x) => x.scheduleId)).toEqual([1, 7, 8]);
    });

    test('createSchedule says a blank schedule may remain when removing it fails', async () => {
      fakeController({ recurring: [rawSchedule(1)], nextId: 7 });
      sched().setScheduleEventByIdAsync.mockRejectedValue(timeout('set schedule'));
      sched().deleteScheduleEventByIdAsync.mockRejectedValue(timeout('delete schedule'));

      const creating = service.createSchedule(normalized(null), false);
      await expect(creating).rejects.toThrow('time out waiting for set schedule response');
      await expect(creating).rejects.toThrow('A blank schedule may remain on the controller.');
    });

    test('deleteSchedule succeeds when the library times out but the schedule is gone', async () => {
      const lists = fakeController({ recurring: [rawSchedule(3), rawSchedule(4)] });
      const applyDelete = sched().deleteScheduleEventByIdAsync.getMockImplementation();
      sched().deleteScheduleEventByIdAsync.mockImplementation(async (id) => {
        await applyDelete(id);
        throw timeout('delete schedule');
      });

      await expect(service.deleteSchedule(3, false)).resolves.toBeUndefined();
      expect(lists[0].map((x) => x.scheduleId)).toEqual([4]);
    });

    test('deleteSchedule confirms the schedule is gone', async () => {
      const lists = fakeController({ recurring: [rawSchedule(3), rawSchedule(4)] });

      await expect(service.deleteSchedule(3, false)).resolves.toBeUndefined();
      expect(sched().deleteScheduleEventByIdAsync).toHaveBeenCalledWith(3);
      expect(lists[0].map((x) => x.scheduleId)).toEqual([4]);
    });

    test('deleteSchedule reports a schedule the controller kept', async () => {
      jest.spyOn(sched(), 'deleteScheduleEventByIdAsync').mockResolvedValue({ val: true });
      const getSpy = jest.spyOn(sched(), 'getScheduleDataAsync').mockResolvedValue({ data: [rawSchedule(3)] });

      await expect(service.deleteSchedule(3, false)).rejects.toThrow("The controller didn't delete the schedule. Try again.");
      expect(getSpy).toHaveBeenCalledTimes(2);
    });

    test('schedulesChanged subscribers are notified until they unsubscribe', () => {
      const callback = jest.fn();
      service.subscribeSchedulesChanged(callback);

      ScreenLogic.screenlogic.emit('scheduleChanged');
      expect(callback).toHaveBeenCalledTimes(1);

      service.unsubscribeSchedulesChanged(callback);
      ScreenLogic.screenlogic.emit('scheduleChanged');
      expect(callback).toHaveBeenCalledTimes(1);
    });

    test('schedulesChanged subscribers keep receiving updates after a reconnect', async () => {
      const callback = jest.fn();
      service.subscribeSchedulesChanged(callback);

      ScreenLogic.screenlogic.removeAllListeners('scheduleChanged');
      jest.spyOn(ScreenLogic.screenlogic, 'connectAsync').mockResolvedValue(true);
      await service.connect();

      ScreenLogic.screenlogic.emit('scheduleChanged');
      expect(callback).toHaveBeenCalledTimes(1);
      service.unsubscribeSchedulesChanged(callback);
    });

    test('a throwing schedulesChanged subscriber does not stop other listeners', () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const failing = jest.fn(() => {
        throw new Error('boom');
      });
      const other = jest.fn();
      service.subscribeSchedulesChanged(failing);
      service.subscribeSchedulesChanged(other);
      // Like the listener a pending schedule write registers.
      const pendingWrite = jest.fn();
      ScreenLogic.screenlogic.once('scheduleChanged', pendingWrite);

      ScreenLogic.screenlogic.emit('scheduleChanged');
      expect(other).toHaveBeenCalled();
      expect(pendingWrite).toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalled();

      service.unsubscribeSchedulesChanged(failing);
      service.unsubscribeSchedulesChanged(other);
    });
  });
});
