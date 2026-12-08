'use strict';

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { ScheduleEditor, paneTop } = require('../src/schedules-pane');

const draft = {
  circuitId: 6,
  start: '08:00',
  stop: '17:30',
  dayMask: 0x1f,
  heatCmd: 4,
  applySetPoint: false,
  heatSetPoint: 80,
};

function renderEditor(overrides) {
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
      options: [{ id: 6, name: 'Pool', bodyIndex: 0 }],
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

describe('ScheduleEditor', () => {
  // An edit made while a save is in flight would be lost when the editor
  // closes on success, so the fields are locked until the save settles.
  test('locks the fields while a save is in flight', () => {
    expect(renderEditor({ busy: 'save' })).toMatch(/<fieldset class="schedule-editor-fields" disabled=""/);
  });

  test('leaves the fields editable otherwise', () => {
    const html = renderEditor({ busy: false });
    expect(html).toContain('<fieldset class="schedule-editor-fields"');
    expect(html).not.toMatch(/<fieldset class="schedule-editor-fields" disabled/);
  });
});

describe('paneTop', () => {
  // The pane opens below the header, so the calendar button that toggles it
  // stays visible and clickable.
  test('places the pane just below the header', () => {
    expect(paneTop(116)).toBe(128);
  });

  test('keeps a margin from the top when the header has scrolled away', () => {
    expect(paneTop(-40)).toBe(12);
  });
});
