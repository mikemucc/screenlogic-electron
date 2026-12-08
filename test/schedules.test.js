'use strict';

const s = require('../src/schedules');

// A schedule as node-screenlogic decodes it. flags 0x4 is a bit this app does
// not know about, so it must survive every round trip.
const raw = {
  scheduleId: 3,
  circuitId: 6,
  startTime: '0800',
  stopTime: '1730',
  dayMask: 0x1f,
  flags: 0x4,
  heatCmd: 3,
  heatSetPoint: 84,
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
};

const schedule = {
  id: 3,
  runOnce: false,
  circuitId: 6,
  start: 480,
  stop: 1050,
  dayMask: 0x1f,
  flags: 0x4,
  heatCmd: 3,
  heatSetPoint: 84,
};

const circuitArray = [
  { circuitId: 6, name: 'Pool', function: 2, interface: 0, eggTimer: 720 },
  { circuitId: 1, name: 'Spa', function: 1, interface: 1, eggTimer: 60 },
  { circuitId: 9, name: 'Aux Hidden', function: 0, interface: 5, eggTimer: 720 },
  { circuitId: 4, name: 'Cleaner', function: 5, interface: 0, eggTimer: 90 },
];

describe('time conversion', () => {
  test('hhmmToMinutes reads the controller time format', () => {
    expect(s.hhmmToMinutes('0800')).toBe(480);
    expect(s.hhmmToMinutes('2359')).toBe(1439);
    expect(s.hhmmToMinutes('0000')).toBe(0);
  });

  test('minutesToTime gives the time input format', () => {
    expect(s.minutesToTime(65)).toBe('01:05');
    expect(s.minutesToTime(1439)).toBe('23:59');
  });

  test('timeToMinutes reads the time input format', () => {
    expect(s.timeToMinutes('17:30')).toBe(1050);
    expect(s.timeToMinutes('00:00')).toBe(0);
  });
});

describe('days', () => {
  test('dayBitForDate maps a local date to its day bit', () => {
    expect(s.dayBitForDate(new Date(2026, 11, 7))).toBe(0x1); // Monday
    expect(s.dayBitForDate(new Date(2026, 11, 12))).toBe(0x20); // Saturday
    expect(s.dayBitForDate(new Date(2026, 11, 13))).toBe(0x40); // Sunday
  });

  test('daysLabel names common sets and lists the rest', () => {
    expect(s.daysLabel(0x7f)).toBe('Every day');
    expect(s.daysLabel(0x1f)).toBe('Weekdays');
    expect(s.daysLabel(0x60)).toBe('Weekends');
    expect(s.daysLabel(0x15)).toBe('Mon · Wed · Fri');
    expect(s.daysLabel(0x40)).toBe('Sun');
    expect(s.daysLabel(0)).toBe('No days');
  });
});

describe('formatRange', () => {
  test('shows start and stop', () => {
    expect(s.formatRange(480, 1050)).toBe('08:00 → 17:30');
  });

  test('marks a schedule that ends after midnight', () => {
    expect(s.formatRange(1320, 120)).toBe('22:00 → 02:00 +1 day');
  });
});

describe('withFlags', () => {
  test('sets the run-once and set point bits and keeps unknown bits', () => {
    expect(s.withFlags(0x4, { runOnce: true, applySetPoint: true })).toBe(0x7);
    expect(s.withFlags(0x7, { runOnce: false, applySetPoint: false })).toBe(0x4);
    expect(s.withFlags(0, { runOnce: false, applySetPoint: true })).toBe(0x2);
  });
});

describe('normalizeSchedule and toSetArgs', () => {
  test('normalizeSchedule converts library data to minutes', () => {
    expect(s.normalizeSchedule(raw, false)).toEqual(schedule);
  });

  test('normalizeSchedule takes the kind from the list it came from', () => {
    expect(s.normalizeSchedule(raw, true).runOnce).toBe(true);
  });

  test('toSetArgs orders the arguments as setScheduleEventById takes them', () => {
    expect(s.toSetArgs(schedule)).toEqual([3, 6, 480, 1050, 0x1f, 0x4, 3, 84]);
  });
});

describe('sameSchedule', () => {
  const body = { ...schedule, flags: 0x2, heatCmd: 3, heatSetPoint: 84 };

  test('matches an identical schedule', () => {
    expect(s.sameSchedule(body, { ...body }, true)).toBe(true);
  });

  test.each([
    ['circuitId', 7],
    ['start', 481],
    ['stop', 1051],
    ['dayMask', 0x1e],
    ['flags', 0x3],
  ])('a different %s is always a mismatch', (field, value) => {
    expect(s.sameSchedule(body, { ...body, [field]: value }, false)).toBe(false);
    expect(s.sameSchedule(body, { ...body, [field]: value }, true)).toBe(false);
  });

  test('a non-body schedule ignores heat settings', () => {
    const stored = { ...schedule, flags: schedule.flags | 0x2, heatCmd: 0, heatSetPoint: 40 };
    expect(s.sameSchedule(schedule, stored, false)).toBe(true);
  });

  test('a body schedule compares the heat mode and the set point flag', () => {
    expect(s.sameSchedule(body, { ...body, heatCmd: 4 }, true)).toBe(false);
    expect(s.sameSchedule(body, { ...body, flags: 0 }, true)).toBe(false);
  });

  test('a body schedule compares the set point only when it applies', () => {
    expect(s.sameSchedule(body, { ...body, heatSetPoint: 90 }, true)).toBe(false);
    const noSetPoint = { ...body, flags: 0 };
    expect(s.sameSchedule(noSetPoint, { ...noSetPoint, heatSetPoint: 90 }, true)).toBe(true);
  });

  test('unknown flag bits do not count', () => {
    expect(s.sameSchedule(body, { ...body, flags: body.flags | 0x10 }, true)).toBe(true);
  });

  // The controller sets a run-once schedule's stop time to its start plus the
  // circuit's egg timer, whatever stop time was sent.
  test('a run-once schedule ignores the stop time, which the egg timer sets', () => {
    const once = { ...schedule, runOnce: true, flags: 0x1, start: 180, stop: 185 };
    expect(s.sameSchedule(once, { ...once, stop: 900 }, false)).toBe(true);
    expect(s.sameSchedule(once, { ...once, start: 240, stop: 960 }, false)).toBe(false);
  });
});

describe('circuitOptions', () => {
  test('offers named circuits, marks pool and spa, and hides interface 5', () => {
    expect(s.circuitOptions(circuitArray, [])).toEqual([
      { id: 6, name: 'Pool', bodyIndex: 0, eggTimer: 720 },
      { id: 1, name: 'Spa', bodyIndex: 1, eggTimer: 60 },
      { id: 4, name: 'Cleaner', bodyIndex: null, eggTimer: 90 },
    ]);
  });

  test('always offers circuits that schedules use, even hidden or unknown ones', () => {
    const options = s.circuitOptions(circuitArray, [9, 42]);
    expect(options).toContainEqual({ id: 9, name: 'Aux Hidden', bodyIndex: null, eggTimer: 720 });
    expect(options).toContainEqual({ id: 42, name: 'Circuit 42', bodyIndex: null, eggTimer: null });
    expect(options).toHaveLength(5);
  });

  test('works without a circuit config', () => {
    expect(s.circuitOptions(undefined, [7])).toEqual([{ id: 7, name: 'Circuit 7', bodyIndex: null, eggTimer: null }]);
  });
});

describe('heatOptions', () => {
  const modes = [{ value: 0, name: 'Off' }, { value: 3, name: 'Heater' }];

  test("adds Don't change to the system's heat modes", () => {
    expect(s.heatOptions(modes, 4)).toEqual([
      { value: 0, name: 'Off' },
      { value: 3, name: 'Heater' },
      { value: 4, name: "Don't change" },
    ]);
  });

  test('keeps a stored mode the system does not offer selectable', () => {
    expect(s.heatOptions(modes, 1)).toContainEqual({ value: 1, name: 'Solar' });
  });
});

describe('drafts', () => {
  const draft = {
    circuitId: 6,
    start: '08:00',
    stop: '17:30',
    dayMask: 0x1f,
    heatCmd: 3,
    applySetPoint: false,
    heatSetPoint: 84,
  };

  test('draftFrom gives form values', () => {
    expect(s.draftFrom(schedule)).toEqual(draft);
    expect(s.draftFrom({ ...schedule, flags: 0x6 }).applySetPoint).toBe(true);
  });

  test('changedFields lists only the fields that differ', () => {
    expect(s.changedFields(draft, draft)).toEqual([]);
    expect(s.changedFields({ ...draft, stop: '18:00' }, draft)).toEqual(['stop']);
    expect(s.changedFields({ ...draft, dayMask: 0x7f, heatCmd: 4 }, draft)).toEqual(['dayMask', 'heatCmd']);
  });

  // Fields the editor hides, or that are not written, are not changes.
  test('changedFields ignores heat settings on a circuit that is not the pool or spa', () => {
    expect(s.changedFields({ ...draft, heatCmd: 4, applySetPoint: true }, draft, false)).toEqual([]);
  });

  test('changedFields counts the set point only when it applies', () => {
    expect(s.changedFields({ ...draft, heatSetPoint: NaN }, draft, true)).toEqual([]);
    expect(s.changedFields({ ...draft, applySetPoint: true, heatSetPoint: 90 }, draft, true)).toEqual(['applySetPoint', 'heatSetPoint']);
  });

  test('scheduleFrom writes no heat settings for a circuit that is not the pool or spa', () => {
    const edited = { ...draft, circuitId: 12, applySetPoint: true, heatSetPoint: 90 };
    const result = s.scheduleFrom(edited, { id: 3, runOnce: false, flags: 0x6, original: draft }, false);
    expect(result.heatCmd).toBe(4);
    expect(result.flags).toBe(0x4);
    expect(result.heatSetPoint).toBe(84);
  });

  test('scheduleFrom keeps the stored set point when the set point does not apply', () => {
    const edited = { ...draft, heatSetPoint: NaN };
    expect(s.scheduleFrom(edited, { id: 3, runOnce: false, flags: 0, original: draft }, true).heatSetPoint).toBe(84);
  });

  test('scheduleFrom an untouched draft gives back the original schedule', () => {
    const base = { id: schedule.id, runOnce: schedule.runOnce, flags: schedule.flags };
    expect(s.scheduleFrom(s.draftFrom(schedule), base)).toEqual(schedule);
  });

  test('scheduleFrom applies edits and keeps unknown flag bits', () => {
    const edited = { ...draft, start: '06:15', applySetPoint: true, heatSetPoint: 86 };
    expect(s.scheduleFrom(edited, { id: null, runOnce: true, flags: 0x4 })).toEqual({
      id: null,
      runOnce: true,
      circuitId: 6,
      start: 375,
      stop: 1050,
      dayMask: 0x1f,
      flags: 0x7,
      heatCmd: 3,
      heatSetPoint: 86,
    });
  });
});

describe('validate', () => {
  const valid = {
    circuitId: 6,
    start: '08:00',
    stop: '10:00',
    dayMask: 0x7f,
    heatCmd: 4,
    applySetPoint: false,
    heatSetPoint: 80,
  };

  test('accepts a complete draft', () => {
    expect(s.validate(valid)).toEqual([]);
  });

  // With no circuit config, a new schedule starts on circuit 0.
  test('requires a circuit', () => {
    expect(s.validate({ ...valid, circuitId: 0 })).toEqual(['Pick a circuit.']);
  });

  test('requires at least one day', () => {
    expect(s.validate({ ...valid, dayMask: 0 })).toEqual(['Pick at least one day.']);
  });

  test('rejects equal start and stop', () => {
    expect(s.validate({ ...valid, stop: '08:00' })).toEqual(["Start and stop can't be the same time."]);
  });

  test('requires both times', () => {
    expect(s.validate({ ...valid, start: '' })).toEqual(['Enter a start and a stop time.']);
  });

  test('checks the set point range only when the set point applies', () => {
    expect(s.validate({ ...valid, applySetPoint: true, heatSetPoint: 120 })).toEqual(['Set point must be 40–104°F.']);
    expect(s.validate({ ...valid, applySetPoint: true, heatSetPoint: 104 })).toEqual([]);
    expect(s.validate({ ...valid, applySetPoint: false, heatSetPoint: 120 })).toEqual([]);
  });

  test('allows a schedule that ends after midnight', () => {
    expect(s.validate({ ...valid, start: '22:00', stop: '02:00' })).toEqual([]);
  });

  // A run-once schedule's stop time comes from the circuit's egg timer.
  test('asks a run-once schedule only for a start time', () => {
    expect(s.validate({ ...valid, stop: '08:00' }, true)).toEqual([]);
    expect(s.validate({ ...valid, stop: '' }, true)).toEqual([]);
    expect(s.validate({ ...valid, start: '' }, true)).toEqual(['Enter a start time.']);
  });
});

describe('escapeAction', () => {
  test('Esc dismisses an open confirmation first', () => {
    expect(s.escapeAction({ confirm: 'delete' })).toBe('dismiss');
  });

  test('otherwise Esc closes the pane', () => {
    expect(s.escapeAction({ confirm: null })).toBe('close');
    expect(s.escapeAction(null)).toBe('close');
  });
});

describe('paneCircuitOptions', () => {
  const lists = { recurring: [{ ...schedule, id: 1, circuitId: 9 }], runOnce: [] };

  test('names every listed schedule, hidden circuits included', () => {
    expect(s.paneCircuitOptions(circuitArray, lists, null).rows.map((o) => o.id)).toContain(9);
  });

  test('offers a hidden circuit only in the editor of a schedule that uses it', () => {
    expect(s.paneCircuitOptions(circuitArray, lists, 6).editor.map((o) => o.id)).toEqual([6, 1, 4]);
    expect(s.paneCircuitOptions(circuitArray, lists, 9).editor.map((o) => o.id)).toContain(9);
  });
});

describe('formatDuration', () => {
  test.each([
    [720, '12 h'],
    [90, '1 h 30 min'],
    [45, '45 min'],
  ])('%i minutes reads as %s', (minutes, text) => {
    expect(s.formatDuration(minutes)).toBe(text);
  });
});

describe('defaultsForNew', () => {
  const options = s.circuitOptions(circuitArray, []);

  test('a recurring schedule starts on the pool, 08:00 to 10:00, every day', () => {
    expect(s.defaultsForNew({ runOnce: false, options, today: new Date(2026, 11, 7), setPoints: [82, 100] })).toEqual({
      circuitId: 6,
      start: '08:00',
      stop: '10:00',
      dayMask: 0x7f,
      heatCmd: 4,
      applySetPoint: false,
      heatSetPoint: 82,
    });
  });

  test('a run-once schedule starts on today', () => {
    expect(s.defaultsForNew({ runOnce: true, options, today: new Date(2026, 11, 7), setPoints: [82] }).dayMask).toBe(0x1);
  });

  test("without a pool it uses the first circuit and that body's set point", () => {
    const spaFirst = [{ id: 1, name: 'Spa', bodyIndex: 1 }, { id: 4, name: 'Cleaner', bodyIndex: null }];
    const draft = s.defaultsForNew({ runOnce: false, options: spaFirst, today: new Date(), setPoints: [82, 100] });
    expect(draft.circuitId).toBe(1);
    expect(draft.heatSetPoint).toBe(100);
  });

  test('falls back to 80°F without a set point', () => {
    const draft = s.defaultsForNew({ runOnce: false, options: [{ id: 4, name: 'Cleaner', bodyIndex: null }], today: new Date(), setPoints: [] });
    expect(draft.heatSetPoint).toBe(80);
  });
});

describe('rebaseEditor', () => {
  const original = s.draftFrom(schedule);

  test('a clean draft follows the refreshed schedule', () => {
    const refreshed = [{ ...schedule, stop: 1080 }];
    const result = s.rebaseEditor({ id: 3, original, draft: original }, refreshed);
    expect(result.deleted).toBe(false);
    expect(result.original.stop).toBe('18:00');
    expect(result.draft.stop).toBe('18:00');
  });

  // Another app changed the stop time while this one edits the start: the
  // edit is kept and the other change is not overwritten on save.
  test("a dirty draft keeps the user's edits and takes the rest from the controller", () => {
    const draft = { ...original, start: '07:00' };
    const result = s.rebaseEditor({ id: 3, original, draft }, [{ ...schedule, stop: 1080 }]);
    expect(result.original).toEqual({ ...original, stop: '18:00' });
    expect(result.draft).toEqual({ ...original, start: '07:00', stop: '18:00' });
    expect(result.deleted).toBe(false);
  });

  test('takes the flags the controller holds now', () => {
    const result = s.rebaseEditor({ id: 3, flags: 0x4, original, draft: original }, [{ ...schedule, flags: 0x14 }]);
    expect(result.flags).toBe(0x14);
  });

  test('a schedule missing from the refresh is marked deleted and the draft is kept', () => {
    const draft = { ...original, start: '07:00' };
    expect(s.rebaseEditor({ id: 3, original, draft }, [])).toEqual({ original, draft, deleted: true });
  });
});

describe('sortByStart', () => {
  test('sorts by start time, then id, without changing the input', () => {
    const list = [
      { ...schedule, id: 5, start: 600 },
      { ...schedule, id: 2, start: 480 },
      { ...schedule, id: 1, start: 600 },
    ];
    expect(s.sortByStart(list).map((x) => x.id)).toEqual([2, 1, 5]);
    expect(list.map((x) => x.id)).toEqual([5, 2, 1]);
  });
});
