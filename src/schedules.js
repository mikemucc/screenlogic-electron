'use strict';

// Pure helpers for controller schedules, used by the service (in preload) and
// by the renderer's schedules pane. They use neither React nor Electron.
//
// Formats: node-screenlogic reads times as "HHMM" strings but writes minutes
// past midnight; <input type="time"> uses "HH:MM". A Schedule here keeps
// minutes; a Draft (the editor's form values) keeps "HH:MM".

const DAY_KEYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ALL_DAYS = 0x7f;
const WEEKDAYS = 0x1f;
const WEEKENDS = 0x60;

// flags bit 0: run-once schedule. Bit 1: apply heatSetPoint. Other bits are
// undocumented and must be kept as the controller sent them.
const FLAG_RUN_ONCE = 0x1;
const FLAG_APPLY_SET_POINT = 0x2;

const HEAT_CMD_DONT_CHANGE = 4;
const HEAT_CMD_NAMES = { 0: 'Off', 1: 'Solar', 2: 'Solar Preferred', 3: 'Heater', 4: "Don't change" };

const SET_POINT_MIN = 40;
const SET_POINT_MAX = 104;
const DEFAULT_SET_POINT = 80;

const DRAFT_FIELDS = ['circuitId', 'start', 'stop', 'dayMask', 'heatCmd', 'applySetPoint', 'heatSetPoint'];
const HEAT_FIELDS = ['heatCmd', 'applySetPoint', 'heatSetPoint'];

const pad2 = (n) => String(n).padStart(2, '0');

function hhmmToMinutes(hhmm) {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2, 4));
}

function minutesToTime(min) {
  return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
}

function timeToMinutes(time) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

// getDay() counts from Sunday = 0; the day mask counts from Monday = bit 0.
function dayBitForDate(date) {
  return 1 << ((date.getDay() + 6) % 7);
}

function daysLabel(dayMask) {
  if (dayMask === ALL_DAYS) return 'Every day';
  if (dayMask === WEEKDAYS) return 'Weekdays';
  if (dayMask === WEEKENDS) return 'Weekends';
  const days = DAY_KEYS.filter((_, i) => dayMask & (1 << i));
  return days.length ? days.join(' · ') : 'No days';
}

function formatRange(start, stop) {
  const range = `${minutesToTime(start)} → ${minutesToTime(stop)}`;
  return stop < start ? `${range} +1 day` : range;
}

function withFlags(flags, { runOnce, applySetPoint }) {
  let next = flags & ~(FLAG_RUN_ONCE | FLAG_APPLY_SET_POINT);
  if (runOnce) next |= FLAG_RUN_ONCE;
  if (applySetPoint) next |= FLAG_APPLY_SET_POINT;
  return next;
}

function normalizeSchedule(raw, runOnce) {
  return {
    id: raw.scheduleId,
    runOnce,
    circuitId: raw.circuitId,
    start: hhmmToMinutes(raw.startTime),
    stop: hhmmToMinutes(raw.stopTime),
    dayMask: raw.dayMask,
    flags: raw.flags,
    heatCmd: raw.heatCmd,
    heatSetPoint: raw.heatSetPoint,
  };
}

function toSetArgs(s) {
  return [s.id, s.circuitId, s.start, s.stop, s.dayMask, s.flags, s.heatCmd, s.heatSetPoint];
}

// Whether a schedule read back from the controller holds what was written.
// Compares only what the user controls: the controller may rewrite fields it
// ignores, such as heat settings on a circuit that is not the pool or spa,
// and a run-once schedule's stop time, which it sets to the start plus the
// circuit's egg timer.
function sameSchedule(expected, stored, isBody) {
  const runOnce = (expected.flags & FLAG_RUN_ONCE) !== 0;
  const sameBasics =
    expected.circuitId === stored.circuitId &&
    expected.start === stored.start &&
    (runOnce || expected.stop === stored.stop) &&
    expected.dayMask === stored.dayMask &&
    (expected.flags & FLAG_RUN_ONCE) === (stored.flags & FLAG_RUN_ONCE);
  if (!sameBasics || !isBody) return sameBasics;

  const appliesSetPoint = (expected.flags & FLAG_APPLY_SET_POINT) !== 0;
  return (
    expected.heatCmd === stored.heatCmd &&
    appliesSetPoint === ((stored.flags & FLAG_APPLY_SET_POINT) !== 0) &&
    (!appliesSetPoint || expected.heatSetPoint === stored.heatSetPoint)
  );
}

function bodyIndexForFunction(fn) {
  if (fn === 2) return 0;
  if (fn === 1) return 1;
  return null;
}

// Circuits a schedule can run. Interface 5 circuits are hidden, as on the
// dashboard, unless a schedule already uses one.
function circuitOptions(circuitArray, usedIds) {
  const config = Array.isArray(circuitArray) ? circuitArray : [];
  const options = config
    .filter((c) => c.interface !== 5 || usedIds.includes(c.circuitId))
    .map((c) => ({
      id: c.circuitId,
      name: c.name || `Circuit ${c.circuitId}`,
      bodyIndex: bodyIndexForFunction(c.function),
      // Minutes; the controller runs a run-once schedule this long.
      eggTimer: c.eggTimer > 0 ? c.eggTimer : null,
    }));
  for (const id of usedIds) {
    if (!options.some((o) => o.id === id)) {
      options.push({ id, name: `Circuit ${id}`, bodyIndex: null, eggTimer: null });
    }
  }
  return options;
}

function heatOptions(heatModes, current) {
  const options = [...heatModes, { value: HEAT_CMD_DONT_CHANGE, name: HEAT_CMD_NAMES[HEAT_CMD_DONT_CHANGE] }];
  if (!options.some((o) => o.value === current)) {
    options.push({ value: current, name: HEAT_CMD_NAMES[current] || `Mode ${current}` });
  }
  return options;
}

function draftFrom(s) {
  return {
    circuitId: s.circuitId,
    start: minutesToTime(s.start),
    stop: minutesToTime(s.stop),
    dayMask: s.dayMask,
    heatCmd: s.heatCmd,
    applySetPoint: (s.flags & FLAG_APPLY_SET_POINT) !== 0,
    heatSetPoint: s.heatSetPoint,
  };
}

// Fields that differ and would be written differently: heat settings count
// only for the pool or spa, and the set point only when it applies (the
// editor hides it otherwise, and scheduleFrom keeps the stored one).
function changedFields(draft, original, isBody = true) {
  return DRAFT_FIELDS.filter((field) => {
    if (!isBody && HEAT_FIELDS.includes(field)) return false;
    if (field === 'heatSetPoint' && !draft.applySetPoint) return false;
    return draft[field] !== original[field];
  });
}

// A run-once schedule has no stop time to check: the controller sets it
// from the circuit's egg timer.
function validate(draft, runOnce = false) {
  const errors = [];
  if (!(draft.circuitId > 0)) {
    errors.push('Pick a circuit.');
  }
  if (runOnce) {
    if (!draft.start) errors.push('Enter a start time.');
  } else if (!draft.start || !draft.stop) {
    errors.push('Enter a start and a stop time.');
  } else if (draft.start === draft.stop) {
    errors.push("Start and stop can't be the same time.");
  }
  if (!draft.dayMask) {
    errors.push('Pick at least one day.');
  }
  if (draft.applySetPoint && !(draft.heatSetPoint >= SET_POINT_MIN && draft.heatSetPoint <= SET_POINT_MAX)) {
    errors.push(`Set point must be ${SET_POINT_MIN}–${SET_POINT_MAX}°F.`);
  }
  return errors;
}

// The schedule to write. Only what the editor shows comes from the draft: a
// circuit that is not the pool or spa gets "Don't change" and no set point,
// and a set point that does not apply keeps the stored value
// (base.original, when there is one).
function scheduleFrom(draft, base, isBody = true) {
  const applySetPoint = isBody && draft.applySetPoint;
  const stored = base.original ? base.original.heatSetPoint : draft.heatSetPoint;
  return {
    id: base.id,
    runOnce: base.runOnce,
    circuitId: draft.circuitId,
    start: timeToMinutes(draft.start),
    stop: timeToMinutes(draft.stop),
    dayMask: draft.dayMask,
    flags: withFlags(base.flags, { runOnce: base.runOnce, applySetPoint }),
    heatCmd: isBody ? draft.heatCmd : HEAT_CMD_DONT_CHANGE,
    heatSetPoint: applySetPoint ? draft.heatSetPoint : Number.isFinite(stored) ? stored : DEFAULT_SET_POINT,
  };
}

function defaultsForNew({ runOnce, options, today, setPoints }) {
  const circuit = options.find((o) => o.bodyIndex === 0) || options[0];
  const setPoint = circuit && circuit.bodyIndex !== null ? setPoints[circuit.bodyIndex] : undefined;
  return {
    circuitId: circuit ? circuit.id : 0,
    start: '08:00',
    stop: '10:00',
    dayMask: runOnce ? dayBitForDate(today) : ALL_DAYS,
    heatCmd: HEAT_CMD_DONT_CHANGE,
    applySetPoint: false,
    heatSetPoint: setPoint || DEFAULT_SET_POINT,
  };
}

// Applies a refreshed schedule list to an open editor. The user's edits are
// kept; every other field, and the flags, follow the controller, so saving
// does not undo a change made elsewhere. A vanished schedule is flagged.
function rebaseEditor(editor, refreshed) {
  const stored = refreshed.find((x) => x.id === editor.id);
  if (!stored) {
    return { original: editor.original, draft: editor.draft, deleted: true };
  }
  const fresh = draftFrom(stored);
  const draft = { ...fresh };
  for (const field of DRAFT_FIELDS) {
    if (editor.draft[field] !== editor.original[field]) draft[field] = editor.draft[field];
  }
  return { original: fresh, draft, deleted: false, flags: stored.flags };
}

// What Esc does: dismiss an open confirmation, else close the pane.
function escapeAction(editor) {
  return editor && editor.confirm ? 'dismiss' : 'close';
}

// Circuits for the pane: rows name every listed schedule, hidden circuits
// included; the editor offers a hidden circuit only to a schedule that uses it.
function paneCircuitOptions(circuitArray, lists, editorCircuitId) {
  const used = lists ? [...lists.recurring, ...lists.runOnce].map((s) => s.circuitId) : [];
  const own = editorCircuitId === null || editorCircuitId === undefined ? [] : [editorCircuitId];
  return { rows: circuitOptions(circuitArray, used), editor: circuitOptions(circuitArray, own) };
}

function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

function sortByStart(list) {
  return [...list].sort((a, b) => a.start - b.start || a.id - b.id);
}

module.exports = {
  formatDuration,
  escapeAction,
  paneCircuitOptions,
  DAY_KEYS,
  ALL_DAYS,
  FLAG_RUN_ONCE,
  FLAG_APPLY_SET_POINT,
  HEAT_CMD_DONT_CHANGE,
  SET_POINT_MIN,
  SET_POINT_MAX,
  hhmmToMinutes,
  minutesToTime,
  timeToMinutes,
  dayBitForDate,
  daysLabel,
  formatRange,
  withFlags,
  normalizeSchedule,
  toSetArgs,
  sameSchedule,
  circuitOptions,
  heatOptions,
  draftFrom,
  changedFields,
  validate,
  scheduleFrom,
  defaultsForNew,
  rebaseEditor,
  sortByStart,
};
