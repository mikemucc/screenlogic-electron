'use strict';

// Pure helpers renderer.js uses to turn controller data into UI state. They
// use neither React nor Electron, so the tests can run them in Node.

const HEAT_MODE_OFF = { value: 0, name: 'Off' };
const HEAT_MODE_SOLAR = { value: 1, name: 'Solar' };
const HEAT_MODE_SOLAR_PREFERRED = { value: 2, name: 'Solar Preferred' };
const HEAT_MODE_HEATER = { value: 3, name: 'Heater' };

const HEAT_PUMP_FLAGS = [
  'solarHeatPumpPresent',
  'body1HeatPumpPresent',
  'body2HeatPumpPresent',
  'thermaFloPresent',
  'thermaFloCoolPresent',
];

const LIGHT_COMMAND_OFF = 0;
const LIGHT_COMMAND_ON = 1;

function hasAnyFlag(heaterConfig, flags) {
  return !!heaterConfig && flags.some((flag) => heaterConfig[flag]);
}

// The heat modes to offer, from the equipment configuration's heater config
// and/or the one in the live equipment state.
function getHeatModes(cfg, stateHeaterConfig) {
  const configHc = (cfg && cfg.heaterConfig) || null;
  const stateHc = stateHeaterConfig || null;
  if (!configHc && !stateHc) {
    return [HEAT_MODE_OFF];
  }

  const solarFlags = ['body1SolarPresent', 'body2SolarPresent'];
  const hasSolar = hasAnyFlag(configHc, solarFlags) || hasAnyFlag(stateHc, solarFlags);
  const hasSolarHeatPump =
    hasAnyFlag(configHc, ['solarHeatPumpPresent']) ||
    hasAnyFlag(stateHc, ['solarHeatPumpPresent', 'body1HeatPumpPresent', 'body2HeatPumpPresent']);
  const hasHeatPump = hasAnyFlag(configHc, HEAT_PUMP_FLAGS) || hasAnyFlag(stateHc, HEAT_PUMP_FLAGS);

  const modes = [HEAT_MODE_OFF];
  if (hasHeatPump) {
    if (hasSolar || hasSolarHeatPump) modes.push(HEAT_MODE_SOLAR);
    if (hasSolarHeatPump) modes.push(HEAT_MODE_SOLAR_PREFERRED);
    modes.push(HEAT_MODE_HEATER);
  } else if (hasSolar) {
    modes.push(HEAT_MODE_SOLAR);
  } else {
    // A heater config with no recognised flags still gets a plain heater.
    modes.push(HEAT_MODE_HEATER);
  }
  return modes;
}

function sameHeatModes(a, b) {
  return a === b || (
    Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
    a.every((mode, i) => mode.value === b[i].value && mode.name === b[i].name)
  );
}

// A controller heat mode this app does not offer is shown as Off.
function normalizeHeatMode(mode, heatModes) {
  const value = mode || 0;
  return heatModes.some((m) => m.value === value) ? value : 0;
}

function isBodyHeating(heatMode, setPoint, temp) {
  return heatMode > 0 && (setPoint || 80) > (temp || 0);
}

function indexCircuits(circuitArray) {
  const byId = new Map();
  for (const circuit of circuitArray || []) {
    byId.set(circuit.id, circuit);
  }
  return byId;
}

// Returns `obj` itself when `changes` would not alter it, so React can skip
// re-rendering for updates that change nothing.
function patch(obj, changes) {
  for (const key of Object.keys(changes)) {
    if (obj[key] !== changes[key]) {
      return { ...obj, ...changes };
    }
  }
  return obj;
}

// Array#map that returns `list` itself when `fn` returned every item unchanged.
function mapStable(list, fn) {
  let changed = false;
  const next = list.map((item, index) => {
    const result = fn(item, index);
    if (result !== item) changed = true;
    return result;
  });
  return changed ? next : list;
}

// Copy on/off state (and light color) from the controller onto circuit items.
function applyCircuitStates(items, circuitsById) {
  return mapStable(items, (item) => {
    const server = circuitsById.get(item.id);
    return server ? patch(item, { state: !!server.state, color: server.colorSet }) : item;
  });
}

// Merge an equipment state update from the controller into the body cards.
function mergeBodiesUpdate(bodies, state, circuitsById, heatModes) {
  return mapStable(bodies, (body, index) => {
    const serverBody = state.bodies[index];
    if (!serverBody) return body;
    const temp = serverBody.currentTemp || body.temp;
    const setPoint = serverBody.setPoint || body.setPoint;
    const heatMode = normalizeHeatMode(serverBody.heatMode, heatModes);
    const bodyCircuit = body.circuitData && circuitsById.get(body.circuitData.id);
    return patch(body, {
      temp,
      setPoint,
      heatMode,
      isHeating: isBodyHeating(heatMode, setPoint, temp),
      isOn: bodyCircuit ? !!bodyCircuit.state : body.isOn,
      pending: false,
      heatModes: sameHeatModes(body.heatModes, heatModes) ? body.heatModes : heatModes,
      circuits: applyCircuitStates(body.circuits, circuitsById),
    });
  });
}

// Only the on and off commands change whether the lights are on; color and
// show commands leave it as it was.
function lightStateAfterCommand(currentState, command) {
  if (command === LIGHT_COMMAND_OFF) return false;
  if (command === LIGHT_COMMAND_ON) return true;
  return currentState;
}

module.exports = {
  LIGHT_COMMAND_OFF,
  LIGHT_COMMAND_ON,
  getHeatModes,
  sameHeatModes,
  normalizeHeatMode,
  isBodyHeating,
  indexCircuits,
  patch,
  mapStable,
  applyCircuitStates,
  mergeBodiesUpdate,
  lightStateAfterCommand,
};
