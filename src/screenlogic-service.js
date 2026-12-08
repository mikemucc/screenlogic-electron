'use strict';

const os = require('os');
const ScreenLogic = require('node-screenlogic');
const { FindUnits, RemoteLogin, screenlogic } = ScreenLogic;

const SHUTDOWN_TIMEOUT_MS = 1500;

let currentFinder = null;
let currentRemoteLogin = null;
let clientRegistered = false;
const closedFinders = new WeakSet();
const equipmentStateListeners = new Set();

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
  getChemHistoryData,
  getChemicalData,
  getIntellichlorConfig,
  setIntellichlorOutput,
  setIntellichlorIsActive,
  screenlogic,
  subscribeEquipmentState,
  unsubscribeEquipmentState,
};
