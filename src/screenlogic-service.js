'use strict';

const os = require('os');
const ScreenLogic = require('node-screenlogic');
const { normalizeSchedule, toSetArgs, sameSchedule, FLAG_RUN_ONCE } = require('./schedules');
const { FindUnits, RemoteLogin, screenlogic } = ScreenLogic;

const SHUTDOWN_TIMEOUT_MS = 1500;
const SCHEDULE_TYPE_RECURRING = 0;
const SCHEDULE_TYPE_RUN_ONCE = 1;

// How long to wait before reading a schedule back a second time, when the
// first read does not show the write yet. Mutable so tests can shorten it.
const scheduleTiming = { readBackRetryMs: 500 };

let currentFinder = null;
let currentRemoteLogin = null;
let clientRegistered = false;
const closedFinders = new WeakSet();
const equipmentStateListeners = new Set();
const schedulesChangedListeners = new Set();
let scheduleQueue = Promise.resolve();

function getBroadcastAddresses(interfaces = os.networkInterfaces()) {
  const addresses = new Set();
  for (const list of Object.values(interfaces)) {
    for (const info of list || []) {
      if (!info || info.family !== 'IPv4' || info.internal || !info.netmask) {
        continue;
      }
      const octets = info.address.split('.').map(Number);
      const mask = info.netmask.split('.').map(Number);
      if (octets.length !== 4 || mask.length !== 4) {
        continue;
      }
      addresses.add(octets.map((octet, i) => (octet & mask[i]) | (~mask[i] & 255)).join('.'));
    }
  }
  return [...addresses];
}

// Close a finder exactly once. A search closes its own finder when it ends,
// and closeFinder() can close it earlier, so both paths go through here.
function stopFinder(finder) {
  if (currentFinder === finder) {
    currentFinder = null;
  }
  if (closedFinders.has(finder)) {
    return;
  }
  closedFinders.add(finder);
  finder.close();
}

async function findLocalUnits(searchTimeMs = 5000) {
  const finder = new FindUnits();
  currentFinder = finder;

  // node-screenlogic only broadcasts to 255.255.255.255, which some
  // controllers ignore. Also send to each interface's directed broadcast
  // (e.g. 192.168.1.255) so units on those networks are detected.
  const targets = ['255.255.255.255', ...getBroadcastAddresses()];
  finder.sendServerBroadcast = function sendServerBroadcast() {
    for (const target of targets) {
      try {
        this.finder.send(this.message, 0, this.message.length, 1444, target);
      } catch (err) {
        // Ignore interfaces that reject broadcast (e.g. VPN/down interfaces).
      }
    }
  };

  try {
    return await finder.searchAsync(searchTimeMs);
  } finally {
    stopFinder(finder);
  }
}

async function closeFinder() {
  if (!currentFinder) {
    return false;
  }
  stopFinder(currentFinder);
  return true;
}

async function remoteLogin(systemName) {
  if (!systemName) {
    throw new Error('systemName is required');
  }
  const gateway = new RemoteLogin(systemName);
  currentRemoteLogin = gateway;
  return gateway.connectAsync();
}

async function closeRemoteLogin() {
  if (!currentRemoteLogin) {
    return false;
  }
  await currentRemoteLogin.closeAsync();
  currentRemoteLogin = null;
  return true;
}

// Both init functions close any existing connection first: node-screenlogic's
// connectAsync() opens a new socket without closing the previous one, so
// reconnecting (e.g. Retry) would otherwise leak a socket and a registered
// client on the controller.
async function initWithUnit(server) {
  if (!server || typeof server.address !== 'string' || !server.address) {
    throw new Error('A valid local unit is required to initialize the connection');
  }

  await close();
  screenlogic.initUnit(server);
  return true;
}

async function initConnection(systemName, address, port, password = '', senderId = 0) {
  if (!systemName || !address || !port) {
    throw new Error('systemName, address, and port are required');
  }

  await close();
  screenlogic.init(systemName, address, port, password, senderId);
  return true;
}

async function connect() {
  // closeAsync() removes every listener on the unit, so attach again for each
  // connection or subscribers stop receiving updates after a reconnect.
  attachEquipmentStateDispatcher();
  attachSchedulesChangedDispatcher();
  return screenlogic.connectAsync();
}

async function close() {
  clientRegistered = false;
  return screenlogic.closeAsync();
}

async function addClient(clientId, senderId) {
  const result = await screenlogic.addClientAsync(clientId, senderId);
  clientRegistered = true;
  return result;
}

async function removeClient(clientId, senderId) {
  const result = await screenlogic.removeClientAsync(clientId, senderId);
  clientRegistered = false;
  return result;
}

async function disconnect() {
  if (clientRegistered) {
    await removeClient().catch(() => {});
  }
  await close();
}

// Called when the window closes. Unregisters from controller push updates and
// closes the socket, so the controller does not keep a stale client until it
// times out. Bounded, so an unreachable controller cannot block quitting.
async function shutdown(timeoutMs = SHUTDOWN_TIMEOUT_MS) {
  await closeFinder();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([disconnect(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function getVersion(senderId) {
  return screenlogic.getVersionAsync(senderId);
}

async function pingServer(senderId) {
  return screenlogic.pingServerAsync(senderId);
}

async function reconnect() {
  return screenlogic.reconnectAsync();
}

function status() {
  return screenlogic.status();
}

async function getSystemTime(senderId) {
  return screenlogic.equipment.getSystemTimeAsync(senderId);
}

async function setSystemTime(date, adjustForDST, senderId) {
  return screenlogic.equipment.setSystemTimeAsync(date, adjustForDST, senderId);
}

async function getWeatherForecast(senderId) {
  return screenlogic.equipment.getWeatherForecastAsync(senderId);
}

async function getHistoryData(fromTime, toTime, senderId) {
  return screenlogic.equipment.getHistoryDataAsync(fromTime, toTime, senderId);
}

async function getAllCircuitNames(senderId) {
  return screenlogic.equipment.getAllCircuitNamesAsync(senderId);
}

async function getNCircuitNames(senderId) {
  return screenlogic.equipment.getNCircuitNamesAsync(senderId);
}

async function getCircuitNames(size, senderId) {
  return screenlogic.equipment.getCircuitNamesAsync(size, senderId);
}

async function getCircuitDefinitions(senderId) {
  return screenlogic.equipment.getCircuitDefinitionsAsync(senderId);
}

async function getEquipmentConfiguration(senderId) {
  return screenlogic.equipment.getEquipmentConfigurationAsync(senderId);
}

async function getEquipmentState(senderId) {
  return screenlogic.equipment.getEquipmentStateAsync(senderId);
}

async function getCustomNames(senderId) {
  return screenlogic.equipment.getCustomNamesAsync(senderId);
}

async function setCustomName(idx, name, senderId) {
  return screenlogic.equipment.setCustomNameAsync(idx, name, senderId);
}

async function cancelDelay(senderId) {
  return screenlogic.equipment.cancelDelayAsync(senderId);
}

async function getControllerConfig(senderId) {
  return screenlogic.equipment.getControllerConfigAsync(senderId);
}

async function sendLightCommand(command, senderId) {
  return screenlogic.circuits.sendLightCommandAsync(command, senderId);
}

async function setCircuitRuntimeById(circuitId, runTime, senderId) {
  return screenlogic.circuits.setCircuitRuntimebyIdAsync(circuitId, runTime, senderId);
}

async function setCircuit(circuitId, nameIndex, circuitFunction, circuitInterface, freeze, colorPos, senderId) {
  return screenlogic.circuits.setCircuitAsync(circuitId, nameIndex, circuitFunction, circuitInterface, freeze, colorPos, senderId);
}

async function setCircuitState(circuitId, state, senderId) {
  return screenlogic.circuits.setCircuitStateAsync(circuitId, state, senderId);
}

async function setSetPoint(bodyIndex, temperature, senderId) {
  return screenlogic.bodies.setSetPointAsync(bodyIndex, temperature, senderId);
}

async function setCoolSetPoint(bodyIndex, temperature, senderId) {
  return screenlogic.bodies.setCoolSetPointAsync(bodyIndex, temperature, senderId);
}

async function setHeatMode(bodyIndex, heatMode, senderId) {
  return screenlogic.bodies.setHeatModeAsync(bodyIndex, heatMode, senderId);
}

async function setPumpSpeed(pumpId, circuitId, speed, isRPMs, senderId) {
  return screenlogic.pump.setPumpSpeedAsync(pumpId, circuitId, speed, isRPMs, senderId);
}

async function getPumpStatus(pumpId, senderId) {
  return screenlogic.pump.getPumpStatusAsync(pumpId, senderId);
}

async function setScheduleEventById(scheduleId, circuitId, startTime, stopTime, dayMask, flags, heatCmd, heatSetPoint, senderId) {
  return screenlogic.schedule.setScheduleEventByIdAsync(scheduleId, circuitId, startTime, stopTime, dayMask, flags, heatCmd, heatSetPoint, senderId);
}

async function addNewScheduleEvent(scheduleType, senderId) {
  return screenlogic.schedule.addNewScheduleEventAsync(scheduleType, senderId);
}

async function deleteScheduleEventById(scheduleId, senderId) {
  return screenlogic.schedule.deleteScheduleEventByIdAsync(scheduleId, senderId);
}

async function getScheduleData(scheduleType, senderId) {
  return screenlogic.schedule.getScheduleDataAsync(scheduleType, senderId);
}

// node-screenlogic waits for each reply with unit.once('<event>'), and replies
// carry no request id: two schedule requests in flight at once (say, reading
// recurring and run-once schedules) would both resolve with the first reply.
// So every schedule operation below runs alone, start to finish, in this
// queue. A failed operation does not stop the ones after it.
function enqueueSchedule(task) {
  const run = scheduleQueue.then(task);
  scheduleQueue = run.catch(() => {});
  return run;
}

// Calls a node-screenlogic method that waits for its reply with
// unit.once(event). The library leaves that listener behind when it times
// out; left there, they pile up (Node warns past 10) and a late reply would
// settle a later request. So when the call fails, the listener it added goes.
function tracked(event, call) {
  const before = new Set(screenlogic.rawListeners(event));
  let pending;
  try {
    pending = Promise.resolve(call());
  } catch (err) {
    return Promise.reject(err);
  }
  const added = screenlogic.rawListeners(event).filter((listener) => !before.has(listener));
  return pending.catch((err) => {
    for (const listener of added) screenlogic.removeListener(event, listener);
    throw err;
  });
}

const REFUSED = 'The controller refused the change.';

// The controller acknowledges a schedule add, set, or delete either with that
// command's reply or with a generic scheduleChanged message, and refuses one
// with badParameter. node-screenlogic waits only for the reply, so on the
// other two its promise rejects with a timeout after 2.5 s. Take whichever
// arrives first. Resolves with the library's result, or undefined when
// scheduleChanged came first.
function writeSchedule(event, call) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      screenlogic.removeListener('scheduleChanged', onChanged);
      screenlogic.removeListener('badParameter', onRefused);
    };
    const onChanged = () => {
      cleanup();
      resolve(undefined);
    };
    const onRefused = () => {
      cleanup();
      reject(new Error(REFUSED));
    };
    screenlogic.once('scheduleChanged', onChanged);
    screenlogic.once('badParameter', onRefused);
    // Handling the rejection here also keeps a late timeout, after this
    // promise has already settled, from going unhandled.
    tracked(event, call).then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err) => {
        cleanup();
        reject(err);
      }
    );
  });
}

async function fetchSchedules(runOnce) {
  const result = await tracked('getScheduleData', () =>
    screenlogic.schedule.getScheduleDataAsync(runOnce ? SCHEDULE_TYPE_RUN_ONCE : SCHEDULE_TYPE_RECURRING)
  );
  const data = result && Array.isArray(result.data) ? result.data : [];
  return data.map((raw) => normalizeSchedule(raw, runOnce));
}

const allOtherKind = (list, runOnce) => list.length > 0 && list.every((s) => ((s.flags & FLAG_RUN_ONCE) !== 0) !== runOnce);

// Replies carry no request id, so a late reply to an earlier read can answer
// this one, possibly with the other kind of schedule. A list made up only of
// the other kind is read again, once; if it still is, that is what the
// controller holds.
async function readSchedules(runOnce) {
  const list = await fetchSchedules(runOnce);
  return allOtherKind(list, runOnce) ? fetchSchedules(runOnce) : list;
}

// Reads one kind of schedule until check(list) holds, at most twice: the
// controller may not show a write on the first read. Returns the list, or
// null if the check still fails.
async function readSchedulesUntil(runOnce, check) {
  const first = await readSchedules(runOnce);
  if (check(first)) {
    return first;
  }
  await new Promise((resolve) => setTimeout(resolve, scheduleTiming.readBackRetryMs));
  const second = await readSchedules(runOnce);
  return check(second) ? second : null;
}

// Runs a write and reports its error instead of throwing it. A library
// rejection does not show the write failed: node-screenlogic times out after
// 2.5 s whenever the controller confirms with scheduleChanged, which only
// reaches this app when it is registered for push messages. Callers read the
// schedules back to learn what happened.
async function attemptWrite(event, call) {
  try {
    return { result: await writeSchedule(event, call), error: null };
  } catch (error) {
    return { result: undefined, error };
  }
}

// Reads back after a write until check(list) holds. Throws the write's own
// error when there was one, else `failure`.
async function verifyWrite(writeError, runOnce, check, failure) {
  let list;
  try {
    list = await readSchedulesUntil(runOnce, check);
  } catch (readError) {
    throw writeError || readError;
  }
  if (!list) {
    throw writeError || new Error(failure);
  }
  return list;
}

async function writeAndVerifySchedule(schedule, isBody) {
  const { error } = await attemptWrite('setScheduleEventById', () =>
    screenlogic.schedule.setScheduleEventByIdAsync(...toSetArgs(schedule))
  );
  const stored = (list) => list.find((s) => s.id === schedule.id);
  const list = await verifyWrite(
    error,
    schedule.runOnce,
    (l) => !!stored(l) && sameSchedule(schedule, stored(l), isBody),
    "The controller didn't keep the change. Try again."
  );
  return stored(list);
}

// Deletes a blank schedule left by a failed create. Returns whether it is gone.
async function removeBlankSchedule(id, runOnce) {
  await attemptWrite('deleteScheduleEventById', () => screenlogic.schedule.deleteScheduleEventByIdAsync(id));
  try {
    return !(await readSchedules(runOnce)).some((s) => s.id === id);
  } catch (err) {
    return false;
  }
}

function listSchedules() {
  return enqueueSchedule(async () => {
    const recurring = await readSchedules(false);
    const runOnce = await readSchedules(true);
    return { recurring, runOnce };
  });
}

function saveSchedule(schedule, isBody) {
  return enqueueSchedule(() => writeAndVerifySchedule(schedule, isBody));
}

const BLANK_MAY_REMAIN = 'A blank schedule may remain on the controller.';

// Adding a schedule creates a blank one; filling it in is a second command.
// If that fails, the blank schedule is deleted again.
function createSchedule(schedule, isBody) {
  return enqueueSchedule(async () => {
    const { runOnce } = schedule;
    const before = new Set((await readSchedules(runOnce)).map((s) => s.id));
    const { result: ack, error: addError } = await attemptWrite('addNewScheduleEvent', () =>
      screenlogic.schedule.addNewScheduleEventAsync(runOnce ? SCHEDULE_TYPE_RUN_ONCE : SCHEDULE_TYPE_RECURRING)
    );

    let id = ack && Number.isInteger(ack.val) && ack.val > 0 ? ack.val : null;
    if (id === null) {
      // No id came back (confirmed by scheduleChanged, or the add timed out):
      // the new schedule is the one that was not there before.
      const added = (list) => list.filter((s) => !before.has(s.id));
      const list = await verifyWrite(addError, runOnce, (l) => added(l).length > 0, "Couldn't find the new schedule on the controller.");
      const fresh = added(list);
      if (fresh.length > 1) {
        throw new Error(`Couldn't tell which schedule is the new one. ${BLANK_MAY_REMAIN}`);
      }
      id = fresh[0].id;
    }

    try {
      return await writeAndVerifySchedule({ ...schedule, id }, isBody);
    } catch (err) {
      if (await removeBlankSchedule(id, runOnce)) {
        throw err;
      }
      throw new Error(`${err.message} ${BLANK_MAY_REMAIN}`);
    }
  });
}

function deleteSchedule(id, runOnce) {
  return enqueueSchedule(async () => {
    const { error } = await attemptWrite('deleteScheduleEventById', () => screenlogic.schedule.deleteScheduleEventByIdAsync(id));
    await verifyWrite(error, runOnce, (l) => !l.some((s) => s.id === id), "The controller didn't delete the schedule. Try again.");
  });
}

async function getChemHistoryData(fromTime, toTime, senderId) {
  return screenlogic.chem.getChemHistoryDataAsync(fromTime, toTime, senderId);
}

async function getChemicalData(senderId) {
  return screenlogic.chem.getChemicalDataAsync(senderId);
}

async function getIntellichlorConfig(senderId) {
  return screenlogic.chlor.getIntellichlorConfigAsync(senderId);
}

async function setIntellichlorOutput(poolOutput, spaOutput, senderId) {
  return screenlogic.chlor.setIntellichlorOutputAsync(poolOutput, spaOutput, senderId);
}

async function setIntellichlorIsActive(isActive, senderId) {
  return screenlogic.chlor.setIntellichlorIsActiveAsync(isActive, senderId);
}

// node-screenlogic emits 'equipmentState' both for controller push updates and
// for replies to getEquipmentState(), so subscribers see every state fetch.
function dispatchEquipmentState(state) {
  for (const listener of equipmentStateListeners) {
    try {
      listener(state);
    } catch (err) {
      // A throwing subscriber must not abort the emit: the pending
      // getEquipmentState() call waits on a later listener of the same event.
      console.error('equipmentState listener failed:', err);
    }
  }
}

function attachEquipmentStateDispatcher() {
  if (!screenlogic.listeners('equipmentState').includes(dispatchEquipmentState)) {
    screenlogic.on('equipmentState', dispatchEquipmentState);
  }
}

function subscribeEquipmentState(callback) {
  equipmentStateListeners.add(callback);
  attachEquipmentStateDispatcher();
}

function unsubscribeEquipmentState(callback) {
  equipmentStateListeners.delete(callback);
}

// The controller sends scheduleChanged when schedules change, including from
// another app or the control panel (given addClient succeeded).
function dispatchSchedulesChanged() {
  for (const listener of schedulesChangedListeners) {
    try {
      listener();
    } catch (err) {
      // As with equipmentState: a pending schedule write waits on a later
      // listener of the same event.
      console.error('scheduleChanged listener failed:', err);
    }
  }
}

function attachSchedulesChangedDispatcher() {
  if (!screenlogic.listeners('scheduleChanged').includes(dispatchSchedulesChanged)) {
    screenlogic.on('scheduleChanged', dispatchSchedulesChanged);
  }
}

function subscribeSchedulesChanged(callback) {
  schedulesChangedListeners.add(callback);
  attachSchedulesChangedDispatcher();
}

function unsubscribeSchedulesChanged(callback) {
  schedulesChangedListeners.delete(callback);
}

module.exports = {
  getBroadcastAddresses,
  findLocalUnits,
  closeFinder,
  remoteLogin,
  closeRemoteLogin,
  initWithUnit,
  initConnection,
  connect,
  close,
  shutdown,
  addClient,
  removeClient,
  getVersion,
  pingServer,
  reconnect,
  status,
  getSystemTime,
  setSystemTime,
  getWeatherForecast,
  getHistoryData,
  getAllCircuitNames,
  getNCircuitNames,
  getCircuitNames,
  getCircuitDefinitions,
  getEquipmentConfiguration,
  getEquipmentState,
  getCustomNames,
  setCustomName,
  cancelDelay,
  getControllerConfig,
  sendLightCommand,
  setCircuitRuntimeById,
  setCircuit,
  setCircuitState,
  setSetPoint,
  setCoolSetPoint,
  setHeatMode,
  setPumpSpeed,
  getPumpStatus,
  setScheduleEventById,
  addNewScheduleEvent,
  deleteScheduleEventById,
  getScheduleData,
  listSchedules,
  saveSchedule,
  createSchedule,
  deleteSchedule,
  scheduleTiming,
  getChemHistoryData,
  getChemicalData,
  getIntellichlorConfig,
  setIntellichlorOutput,
  setIntellichlorIsActive,
  screenlogic,
  subscribeEquipmentState,
  unsubscribeEquipmentState,
  subscribeSchedulesChanged,
  unsubscribeSchedulesChanged,
};
