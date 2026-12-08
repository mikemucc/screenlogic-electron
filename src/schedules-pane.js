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

function ScheduleRow({ schedule, option, heatModes, unsaved, onOpen }) {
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
      heat && e('span', null, heat),
      unsaved && e('span', { className: 'schedule-unsaved-badge' }, '● Unsaved')
    )
  );
}

function ScheduleList({ tab, onTab, lists, loading, error, onRetry, options, heatModes, unsavedId, onOpen, onNew }) {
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
      error && e('p', { className: 'schedules-inline-error', role: 'alert' }, error),
      schedules.length === 0
        ? e('p', { className: 'schedules-status' }, current.empty)
        : schedules.map((schedule) =>
            e(ScheduleRow, {
              key: schedule.id,
              schedule,
              option: options.find((o) => o.id === schedule.circuitId),
              heatModes,
              unsaved: schedule.id === unsavedId,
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

function SchedulesPane({ open, onClose, circuitArray, heatModes, setPoints }) {
  const [tab, setTab] = useState('recurring');
  const [lists, setLists] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const loadIdRef = useRef(0);
  const paneRef = useRef(null);
  openRef.current = open;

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
    } catch (err) {
      if (!current()) return;
      setError(err.message || 'Could not load schedules.');
    } finally {
      if (current()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    load();
    paneRef.current?.focus();
  }, [open, load]);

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
      if (evt.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const usedIds = useMemo(
    () => (lists ? [...lists.recurring, ...lists.runOnce].map((s) => s.circuitId) : []),
    [lists]
  );
  const options = useMemo(() => S.circuitOptions(circuitArray, usedIds), [circuitArray, usedIds]);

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
        options,
        heatModes,
        unsavedId: null,
        onOpen: () => {},
        onNew: () => {},
      })
    )
  );
}

module.exports = { SchedulesPane };
