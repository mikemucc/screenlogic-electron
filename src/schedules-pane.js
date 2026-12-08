'use strict';

// The Schedules overlay: a pane that slides in from the right over the
// dashboard, listing the controller's recurring and run-once schedules.
// Bundled into out/renderer.js with renderer.js; it reaches the controller
// only through window.screenlogic.
const React = require('react');
const { useEffect, useState, useRef, useCallback, useMemo } = React;
const e = React.createElement;
const S = require('./schedules');

// Several scheduleChanged messages can arrive for one change; fetch once.
const REFRESH_DEBOUNCE_MS = 300;

const TABS = [
  { key: 'recurring', label: 'Recurring', empty: 'No recurring schedules.' },
  { key: 'runOnce', label: 'Run once', empty: 'No run-once schedules.' },
];

function heatSummary(schedule, option, heatModes) {
  if (!option || option.bodyIndex === null || schedule.heatCmd === S.HEAT_CMD_DONT_CHANGE) {
    return null;
  }
  const mode = S.heatOptions(heatModes, schedule.heatCmd).find((o) => o.value === schedule.heatCmd);
  const setPoint = schedule.flags & S.FLAG_APPLY_SET_POINT ? ` · ${schedule.heatSetPoint}°F` : '';
  return `${mode.name}${setPoint}`;
}

function ScheduleRow({ schedule, option, heatModes, onOpen }) {
  const heat = heatSummary(schedule, option, heatModes);
  return e(
    'button',
    { className: 'schedule-row', onClick: () => onOpen(schedule) },
    e(
      'div',
      { className: 'schedule-row-main' },
      e('span', { className: 'schedule-row-circuit' }, option ? option.name : `Circuit ${schedule.circuitId}`),
      e('span', { className: 'schedule-row-range' }, S.formatRange(schedule.start, schedule.stop))
    ),
    e(
      'div',
      { className: 'schedule-row-sub' },
      e('span', null, S.daysLabel(schedule.dayMask)),
      heat && e('span', null, heat)
    )
  );
}

function ScheduleList({ tab, onTab, lists, loading, error, onRetry, options, heatModes, onOpen, onNew }) {
  const current = TABS.find((t) => t.key === tab);
  const schedules = lists ? S.sortByStart(lists[tab]) : [];

  let body;
  if (!lists && loading) {
    body = e('div', { className: 'schedules-status' }, e('div', { className: 'spinner' }));
  } else if (!lists && error) {
    body = e(
      'div',
      { className: 'schedules-status schedules-error' },
      e('p', null, error),
      e('button', { className: 'retry-btn', onClick: onRetry }, 'Retry')
    );
  } else {
    body = e(
      React.Fragment,
      null,
      error &&
        e(
          'div',
          { className: 'schedules-inline-error with-retry', role: 'alert' },
          e('span', null, error),
          e('button', { className: 'schedule-btn', onClick: onRetry }, 'Retry')
        ),
      schedules.length === 0
        ? e('p', { className: 'schedules-status' }, current.empty)
        : schedules.map((schedule) =>
            e(ScheduleRow, {
              key: schedule.id,
              schedule,
              option: options.find((o) => o.id === schedule.circuitId),
              heatModes,
              onOpen,
            })
          ),
      e('button', { className: 'schedules-new-btn', onClick: onNew }, '+ New schedule')
    );
  }

  return e(
    React.Fragment,
    null,
    e(
      'div',
      { className: 'schedules-tabs', role: 'tablist' },
      TABS.map((t) =>
        e(
          'button',
          {
            key: t.key,
            role: 'tab',
            className: 'schedules-tab',
            'aria-selected': tab === t.key ? 'true' : 'false',
            onClick: () => onTab(t.key),
          },
          lists ? `${t.label} (${lists[t.key].length})` : t.label
        )
      )
    ),
    e('div', { className: 'schedules-body' }, body)
  );
}

const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function Field({ label, changed, children, className }) {
  return e(
    'div',
    { className: `schedule-field${changed ? ' field-changed' : ''}${className ? ` ${className}` : ''}` },
    e('span', { className: 'schedule-field-label' }, label),
    children
  );
}

function EditorActions({ editor, canSave, onSave, onCancel, onConfirm, onDelete, onDiscard }) {
  const busy = !!editor.busy;
  if (editor.confirm === 'delete') {
    return e(
      'div',
      { className: 'schedule-editor-actions' },
      e('span', { className: 'schedule-confirm-text' }, 'Delete this schedule?'),
      e('button', { className: 'schedule-btn', onClick: () => onConfirm(null), disabled: busy }, 'Keep'),
      e(
        'button',
        { className: 'schedule-btn danger-solid schedule-delete-confirm', onClick: onDelete, disabled: busy },
        editor.busy === 'delete' ? 'Deleting…' : 'Delete'
      )
    );
  }
  if (editor.confirm === 'discard') {
    return e(
      'div',
      { className: 'schedule-editor-actions' },
      e('span', { className: 'schedule-confirm-text' }, 'Discard changes?'),
      e('button', { className: 'schedule-btn', onClick: () => onConfirm(null) }, 'Keep editing'),
      e('button', { className: 'schedule-btn danger-solid', onClick: onDiscard }, 'Discard')
    );
  }
  return e(
    'div',
    { className: 'schedule-editor-actions' },
    editor.id !== null &&
      !editor.deleted &&
      e('button', { className: 'schedule-btn danger schedule-delete', onClick: () => onConfirm('delete'), disabled: busy }, 'Delete…'),
    e('span', { className: 'schedule-actions-spacer' }),
    e('button', { className: 'schedule-btn', onClick: onCancel, disabled: busy }, 'Cancel'),
    e(
      'button',
      { className: 'schedule-btn primary schedule-save', onClick: onSave, disabled: !canSave },
      editor.busy === 'save' ? 'Saving…' : 'Save'
    )
  );
}

function ScheduleEditor({ editor, options, heatModes, onDraft, onConfirm, onSave, onDelete, onBack, onCancel, onClose }) {
  const { draft, original } = editor;
  const option = options.find((o) => o.id === draft.circuitId);
  const isBody = !!option && option.bodyIndex !== null;
  const changed = S.changedFields(draft, original, isBody);
  const errors = S.validate(draft, editor.runOnce);
  // A new schedule can be saved as it is; an existing one once it changed.
  const canSave = (editor.id === null || changed.length > 0) && errors.length === 0 && !editor.deleted && !editor.busy;
  const kind = editor.runOnce ? 'Run once' : 'Recurring';
  const title =
    editor.id === null
      ? `New ${editor.runOnce ? 'run-once' : 'recurring'} schedule`
      : `${option ? option.name : `Circuit ${draft.circuitId}`} · ${kind}`;
  const set = (field) => (value) => onDraft({ [field]: value });

  return e(
    React.Fragment,
    null,
    e(
      'div',
      { className: 'schedules-pane-header' },
      e('button', { className: 'schedules-icon-btn', onClick: onBack, disabled: !!editor.busy, 'aria-label': 'Back to schedules' }, '← Schedules'),
      e('h2', { className: 'schedules-pane-title schedule-editor-title' }, title),
      e('button', { className: 'schedules-icon-btn', onClick: onClose, 'aria-label': 'Close schedules', title: 'Close' }, '✕')
    ),
    e(
      'div',
      { className: 'schedule-editor-body' },
      editor.deleted && e('p', { className: 'schedule-banner deleted', role: 'alert' }, 'This schedule was deleted on the controller.'),
      !editor.deleted && changed.length > 0 && e('p', { className: 'schedule-banner unsaved' }, '● Unsaved changes'),
      // Locked while a save or delete runs: the editor closes when it
      // succeeds, so an edit made meanwhile would be lost.
      e(
        'fieldset',
        { className: 'schedule-editor-fields', disabled: !!editor.busy },
      e(
        Field,
        { label: 'Circuit', changed: changed.includes('circuitId') },
        e(
          'select',
          {
            className: 'schedule-input',
            value: draft.circuitId,
            onChange: (evt) => set('circuitId')(Number(evt.target.value)),
            'aria-label': 'Circuit',
          },
          options.map((o) => e('option', { key: o.id, value: o.id }, o.name))
        )
      ),
      e(
        'div',
        { className: 'schedule-field-row' },
        e(
          Field,
          { label: 'Start', changed: changed.includes('start') },
          e('input', {
            type: 'time',
            className: 'schedule-input',
            value: draft.start,
            onChange: (evt) => set('start')(evt.target.value),
            'aria-label': 'Start time',
          })
        ),
        editor.runOnce
          ? // The controller sets a run-once stop time from the egg timer.
            e(
              Field,
              { label: 'Stop' },
              e(
                'p',
                { className: 'schedule-note' },
                option && option.eggTimer
                  ? `Runs ${S.formatDuration(option.eggTimer)}, set by the circuit's egg timer.`
                  : "Set by the circuit's egg timer."
              )
            )
          : e(
              Field,
              { label: 'Stop', changed: changed.includes('stop') },
              e('input', {
                type: 'time',
                className: 'schedule-input',
                value: draft.stop,
                onChange: (evt) => set('stop')(evt.target.value),
                'aria-label': 'Stop time',
              })
            )
      ),
      e(
        Field,
        { label: 'Days', changed: changed.includes('dayMask') },
        e(
          'div',
          { className: 'day-chips' },
          DAY_LETTERS.map((letter, i) => {
            const bit = 1 << i;
            const on = (draft.dayMask & bit) !== 0;
            return e(
              'button',
              {
                key: DAY_NAMES[i],
                className: 'day-chip',
                'aria-pressed': on ? 'true' : 'false',
                'aria-label': DAY_NAMES[i],
                title: DAY_NAMES[i],
                onClick: () => set('dayMask')(draft.dayMask ^ bit),
              },
              letter
            );
          })
        )
      ),
      isBody &&
        e(
          Field,
          { label: 'Heat mode', changed: changed.includes('heatCmd') },
          e(
            'select',
            {
              className: 'schedule-input',
              value: draft.heatCmd,
              onChange: (evt) => set('heatCmd')(Number(evt.target.value)),
              'aria-label': 'Heat mode',
            },
            S.heatOptions(heatModes, draft.heatCmd).map((o) => e('option', { key: o.value, value: o.value }, o.name))
          )
        ),
      isBody &&
        e(
          Field,
          { label: 'Heat set point', changed: changed.includes('applySetPoint') || changed.includes('heatSetPoint') },
          e(
            'label',
            { className: 'schedule-checkbox-row' },
            e('input', {
              type: 'checkbox',
              checked: draft.applySetPoint,
              onChange: (evt) => set('applySetPoint')(evt.target.checked),
            }),
            'Set heat set point to',
            e('input', {
              type: 'number',
              className: 'schedule-input schedule-setpoint-input',
              min: S.SET_POINT_MIN,
              max: S.SET_POINT_MAX,
              value: Number.isNaN(draft.heatSetPoint) ? '' : draft.heatSetPoint,
              disabled: !draft.applySetPoint,
              onChange: (evt) => set('heatSetPoint')(parseInt(evt.target.value, 10)),
              'aria-label': 'Heat set point',
            }),
            '°F'
          )
        )
      ),
      errors.length > 0 && e('ul', { className: 'schedule-errors' }, errors.map((msg) => e('li', { key: msg }, msg))),
      editor.error && e('p', { className: 'schedules-inline-error', role: 'alert' }, editor.error)
    ),
    e(EditorActions, {
      editor,
      canSave,
      onSave: () => onSave(isBody),
      onCancel,
      onConfirm,
      onDelete,
      onDiscard: onCancel,
    })
  );
}

function SchedulesPane({ open, onClose, openerRef, circuitArray, heatModes, setPoints }) {
  const [tab, setTab] = useState('recurring');
  const [lists, setLists] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // The schedule being edited, or null for the list. id null: a new schedule.
  // { id, runOnce, flags, original, draft, deleted, busy, error, confirm }
  const [editor, setEditor] = useState(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const loadIdRef = useRef(0);
  const paneRef = useRef(null);
  const editorRef = useRef(editor);
  openRef.current = open;
  editorRef.current = editor;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Only the latest load applies its result, so a slow early fetch cannot
  // overwrite a newer one.
  const load = useCallback(async () => {
    const loadId = ++loadIdRef.current;
    const current = () => mountedRef.current && loadId === loadIdRef.current;
    setLoading(true);
    try {
      const result = await window.screenlogic.listSchedules();
      if (!current()) return;
      setLists(result);
      setError(null);
      // Keep an open editor in step with the controller. Skipped while this
      // editor's own save or delete runs: it finishes the editor itself.
      setEditor((ed) =>
        ed && ed.id !== null && !ed.busy ? { ...ed, ...S.rebaseEditor(ed, result[ed.runOnce ? 'runOnce' : 'recurring']) } : ed
      );
    } catch (err) {
      if (!current()) return;
      setError(err.message || 'Could not load schedules.');
    } finally {
      if (current()) setLoading(false);
    }
  }, []);

  // Focus moves into the pane on open and, on close, back to the control that
  // opened it (openerRef: the calendar button). Not to whatever had focus
  // before: on macOS a clicked button does not take focus.
  useEffect(() => {
    if (!open) return undefined;
    load();
    paneRef.current?.focus();
    return () => openerRef?.current?.focus();
  }, [open, load, openerRef]);

  // Schedules changed on the controller (from this app or any other).
  useEffect(() => {
    let timer = null;
    const unsubscribe = window.screenlogic.onSchedulesChanged?.(() => {
      if (!openRef.current) return; // the next open fetches anyway
      clearTimeout(timer);
      timer = setTimeout(load, REFRESH_DEBOUNCE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe?.();
    };
  }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (evt) => {
      if (evt.key !== 'Escape') return;
      if (S.escapeAction(editorRef.current) === 'dismiss') {
        setEditor((ed) => ed && { ...ed, confirm: null });
      } else {
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const editorCircuitId = editor ? editor.original.circuitId : null;
  const { rows: rowOptions, editor: options } = useMemo(
    () => S.paneCircuitOptions(circuitArray, lists, editorCircuitId),
    [circuitArray, lists, editorCircuitId]
  );
  const isBodyCircuit = (circuitId) => {
    const option = options.find((o) => o.id === circuitId);
    return !!option && option.bodyIndex !== null;
  };

  const openSchedule = useCallback((schedule) => {
    const draft = S.draftFrom(schedule);
    setEditor({ id: schedule.id, runOnce: schedule.runOnce, flags: schedule.flags, original: draft, draft, deleted: false, busy: false, error: null, confirm: null });
  }, []);

  const newSchedule = () => {
    const runOnce = tab === 'runOnce';
    const draft = S.defaultsForNew({ runOnce, options, today: new Date(), setPoints });
    setEditor({ id: null, runOnce, flags: 0, original: draft, draft, deleted: false, busy: false, error: null, confirm: null });
  };

  const updateDraft = (changes) => setEditor((ed) => ({ ...ed, draft: { ...ed.draft, ...changes } }));
  const setConfirm = (confirm) => setEditor((ed) => ({ ...ed, confirm }));
  const closeEditor = () => setEditor(null);
  const back = () => {
    const ed = editorRef.current;
    if (S.changedFields(ed.draft, ed.original, isBodyCircuit(ed.draft.circuitId)).length > 0) {
      setConfirm('discard');
    } else {
      closeEditor();
    }
  };

  // Runs a save or delete. On success the editor closes and the list
  // reloads; on failure the draft stays, with the error, for another try.
  const runEditorAction = async (busy, action) => {
    setEditor((ed) => ({ ...ed, busy, error: null, confirm: null }));
    try {
      await action();
      if (!mountedRef.current) return;
      setEditor(null);
      load();
    } catch (err) {
      if (!mountedRef.current) return;
      setEditor((ed) => ed && { ...ed, busy: false, error: err.message || 'Something went wrong. Try again.' });
      // A failed write may still have changed something (say, left a blank
      // schedule), so show what the controller holds now.
      load();
    }
  };

  const save = (isBody) => {
    const ed = editorRef.current;
    const schedule = S.scheduleFrom(ed.draft, ed, isBody);
    runEditorAction('save', () =>
      ed.id === null
        ? window.screenlogic.createSchedule(schedule, isBody)
        : window.screenlogic.saveSchedule(schedule, isBody)
    );
  };

  const remove = () => {
    const ed = editorRef.current;
    runEditorAction('delete', () => window.screenlogic.deleteSchedule(ed.id, ed.runOnce));
  };


  return e(
    React.Fragment,
    null,
    e('div', { className: `schedules-backdrop${open ? ' open' : ''}`, onClick: onClose, 'aria-hidden': 'true' }),
    e(
      'aside',
      {
        className: `schedules-pane${open ? ' open' : ''}`,
        role: 'dialog',
        'aria-label': 'Schedules',
        'aria-hidden': open ? undefined : 'true',
        tabIndex: -1,
        ref: paneRef,
      },
      editor
        ? e(ScheduleEditor, {
            editor,
            options,
            heatModes,
            onDraft: updateDraft,
            onConfirm: setConfirm,
            onSave: save,
            onDelete: remove,
            onBack: back,
            onCancel: closeEditor,
            onClose,
          })
        : e(
            React.Fragment,
            null,
            e(
              'div',
              { className: 'schedules-pane-header' },
              e('h2', { className: 'schedules-pane-title' }, 'Schedules'),
              e('button', { className: 'schedules-icon-btn', onClick: onClose, 'aria-label': 'Close schedules', title: 'Close' }, '✕')
            ),
            e(ScheduleList, {
              tab,
              onTab: setTab,
              lists,
              loading,
              error,
              onRetry: load,
              options: rowOptions,
              heatModes,
              onOpen: openSchedule,
              onNew: newSchedule,
            })
          )
    )
  );
}

module.exports = { SchedulesPane, ScheduleEditor, ScheduleList };
