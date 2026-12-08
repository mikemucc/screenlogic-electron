'use strict';

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { ScheduleEditor, ScheduleList } = require('../src/schedules-pane');

const draft = {
  circuitId: 6,
  start: '08:00',
  stop: '17:30',
  dayMask: 0x1f,
  heatCmd: 4,
  applySetPoint: false,
  heatSetPoint: 80,
};

function renderEditor(overrides, options = [{ id: 6, name: 'Pool', bodyIndex: 0, eggTimer: 720 }]) {
  const editor = {
    id: 3,
    runOnce: false,
    flags: 0,
    original: draft,
    draft: { ...draft, stop: '18:00' },
    deleted: false,
    busy: false,
    error: null,
    confirm: null,
    ...overrides,
  };
  const noop = () => {};
  return renderToStaticMarkup(
    React.createElement(ScheduleEditor, {
      editor,
      options,
      heatModes: [{ value: 0, name: 'Off' }],
      onDraft: noop,
      onConfirm: noop,
      onSave: noop,
      onDelete: noop,
      onBack: noop,
      onCancel: noop,
      onClose: noop,
    })
  );
}

describe('ScheduleList', () => {
  // A refresh that fails keeps the list on screen; Retry tries again.
  test('offers Retry when a refresh fails', () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      React.createElement(ScheduleList, {
        tab: 'recurring',
        onTab: noop,
        lists: { recurring: [], runOnce: [] },
        loading: false,
        error: 'Could not load schedules.',
        onRetry: noop,
        options: [],
        heatModes: [],
        onOpen: noop,
        onNew: noop,
      })
    );
    expect(html).toMatch(/schedules-inline-error[^>]*>.*Could not load schedules\..*<button[^>]*>Retry<\/button>/);
  });
});

describe('ScheduleEditor', () => {
  // An edit made while a save is in flight would be lost when the editor
  // closes on success, so the fields are locked until the save settles.
  test('locks the fields while a save is in flight', () => {
    expect(renderEditor({ busy: 'save' })).toMatch(/<fieldset class="schedule-editor-fields" disabled=""/);
  });

  test('a recurring schedule has a stop time', () => {
    expect(renderEditor({ runOnce: false })).toContain('aria-label="Stop time"');
  });

  // The controller sets a run-once schedule's stop time from the circuit's
  // egg timer, so the editor says how long it runs instead of asking.
  test('a run-once schedule shows how long the egg timer runs it', () => {
    const html = renderEditor({ runOnce: true, flags: 1 });
    expect(html).not.toContain('aria-label="Stop time"');
    expect(html).toContain('Runs 12 h, set by the circuit&#x27;s egg timer.');
  });

  test('leaves the fields editable otherwise', () => {
    const html = renderEditor({ busy: false });
    expect(html).toContain('<fieldset class="schedule-editor-fields"');
    expect(html).not.toMatch(/<fieldset class="schedule-editor-fields" disabled/);
  });
});
