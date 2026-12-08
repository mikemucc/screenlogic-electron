'use strict';

const {
  getHeatModes,
  normalizeHeatMode,
  indexCircuits,
  patch,
  mapStable,
  applyCircuitStates,
  mergeBodiesUpdate,
  lightStateAfterCommand,
} = require('../src/renderer-state');

const values = (modes) => modes.map((m) => m.value);

describe('getHeatModes', () => {
  test('offers only Off without any heater config', () => {
    expect(values(getHeatModes(null, null))).toEqual([0]);
    expect(values(getHeatModes({}, undefined))).toEqual([0]);
  });

  test('falls back to a plain heater when no flags are set', () => {
    expect(values(getHeatModes({ heaterConfig: {} }, null))).toEqual([0, 3]);
  });

  test('solar only', () => {
    expect(values(getHeatModes({ heaterConfig: { body1SolarPresent: true } }, null))).toEqual([0, 1]);
  });

  test('heat pump without solar', () => {
    expect(values(getHeatModes({ heaterConfig: { thermaFloPresent: true } }, null))).toEqual([0, 3]);
  });

  test('solar heat pump in the config offers solar preferred', () => {
    expect(values(getHeatModes({ heaterConfig: { solarHeatPumpPresent: true } }, null))).toEqual([0, 1, 2, 3]);
  });

  test('a body heat pump in the live state counts as a solar heat pump', () => {
    expect(values(getHeatModes(null, { body2HeatPumpPresent: true }))).toEqual([0, 1, 2, 3]);
  });

  test('a body heat pump in the config does not', () => {
    expect(values(getHeatModes({ heaterConfig: { body1HeatPumpPresent: true } }, null))).toEqual([0, 3]);
  });
});

describe('normalizeHeatMode', () => {
  const modes = getHeatModes({ heaterConfig: { body1SolarPresent: true } }, null);

  test('keeps an offered mode', () => {
    expect(normalizeHeatMode(1, modes)).toBe(1);
  });

  test('shows a mode the app does not offer as Off', () => {
    expect(normalizeHeatMode(3, modes)).toBe(0);
    expect(normalizeHeatMode(undefined, modes)).toBe(0);
  });
});

describe('patch and mapStable', () => {
  test('patch returns the same object when nothing changes', () => {
    const obj = { a: 1, b: 2 };
    expect(patch(obj, { a: 1 })).toBe(obj);
    expect(patch(obj, { a: 2 })).toEqual({ a: 2, b: 2 });
  });

  test('mapStable returns the same array when no item changes', () => {
    const list = [{ id: 1 }, { id: 2 }];
    expect(mapStable(list, (item) => item)).toBe(list);
    expect(mapStable(list, (item) => ({ ...item }))).not.toBe(list);
  });
});

describe('applyCircuitStates', () => {
  test('copies state and color from the controller', () => {
    const items = [{ id: 1, state: false }, { id: 2, state: true }];
    const result = applyCircuitStates(items, indexCircuits([{ id: 1, state: 1, colorSet: 4 }]));
    expect(result).toEqual([{ id: 1, state: true, color: 4 }, { id: 2, state: true }]);
  });

  test('returns the same array when nothing changed', () => {
    const items = [{ id: 1, state: true, color: 4 }];
    expect(applyCircuitStates(items, indexCircuits([{ id: 1, state: 1, colorSet: 4 }]))).toBe(items);
    expect(applyCircuitStates(items, indexCircuits(undefined))).toBe(items);
  });
});

describe('mergeBodiesUpdate', () => {
  const heatModes = getHeatModes({ heaterConfig: {} }, null);
  const pool = {
    index: 0,
    name: 'Pool',
    temp: 78,
    setPoint: 82,
    heatMode: 3,
    isHeating: true,
    isOn: true,
    pending: false,
    heatModes,
    circuitData: { id: 6 },
    circuits: [{ id: 10, name: 'Cleaner', state: false }],
  };

  test('applies temperatures, heat mode, body power, and circuit states', () => {
    const state = {
      bodies: [{ currentTemp: 83, setPoint: 82, heatMode: 3 }],
      circuitArray: [{ id: 6, state: 0 }, { id: 10, state: 1 }],
    };
    const [merged] = mergeBodiesUpdate([pool], state, indexCircuits(state.circuitArray), heatModes);
    expect(merged).toMatchObject({ temp: 83, isHeating: false, isOn: false });
    expect(merged.circuits[0].state).toBe(true);
  });

  test('returns the same array when the update changes nothing', () => {
    const bodies = [pool];
    const state = { bodies: [{ currentTemp: 78, setPoint: 82, heatMode: 3 }], circuitArray: [{ id: 6, state: 1 }] };
    const sameModes = getHeatModes({ heaterConfig: {} }, null);
    expect(mergeBodiesUpdate(bodies, state, indexCircuits(state.circuitArray), sameModes)).toBe(bodies);
  });

  test('keeps the body power state when the update omits its circuit', () => {
    const state = { bodies: [{ currentTemp: 78, setPoint: 82, heatMode: 3 }] };
    const [merged] = mergeBodiesUpdate([pool], state, indexCircuits(undefined), heatModes);
    expect(merged.isOn).toBe(true);
  });
});

describe('lightStateAfterCommand', () => {
  test('on and off commands set the state', () => {
    expect(lightStateAfterCommand(false, 1)).toBe(true);
    expect(lightStateAfterCommand(true, 0)).toBe(false);
  });

  test('color and show commands leave it unchanged', () => {
    expect(lightStateAfterCommand(true, 13)).toBe(true);
    expect(lightStateAfterCommand(false, 5)).toBe(false);
  });
});
