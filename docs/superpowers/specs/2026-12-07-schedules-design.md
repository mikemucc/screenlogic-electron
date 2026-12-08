# Schedules: view, edit, create, delete (issue #13)

## Intent

Manage the controller's schedules from this app: see the schedules already
on the controller, change them, add new ones, and remove them. The app can
only switch equipment today. Changing when things run means using
another tool, such as the Pentair app or the control panel.

Both kinds of schedule are in scope: **recurring** (runs on the selected
days every week) and **run-once** (a start and days like a recurring
one, but it runs a single cycle and does not repeat). The controller sets
a run-once schedule's stop time itself: the start plus the circuit's egg
timer, whatever stop time is sent (found in the live test; node-screenlogic's
README says the egg timer "also applies to 'run-once' programs").

## What the user sees (decided)

- A **calendar icon** in the header bar. Clicking it opens the Schedules
  pane.
- The pane is an **overlay**. It slides in from the right, full height,
  over the dashboard and does not push or resize it. It may cover the
  calendar icon (the user's decision): a ✕ button in the pane closes it,
  as do Esc and a click on the dimmed area outside it. Esc first
  dismisses an open confirmation. While the pane is open the dashboard
  behind it is inert, and on close focus returns to the calendar icon.
- The pane opens on a **list** of schedules. Clicking a row opens that
  schedule in an **editor** inside the pane (the list/editor approach,
  "B" below).
- The editor **shows what has changed** and has explicit **Save**
  and **Cancel** controls. Nothing is sent to the controller until Save.
- The editor can **delete** the schedule.
- The list can **create** a new schedule.

```
 header: ScreenLogic  i            ⏱  RPM/GPM │ 78°F │ 📅      <- calendar icon
┌──────────────────────────── dashboard (dimmed) ──┬ Schedules ─────────── ✕ ┐
│                                                  │ [Recurring 3] Run once 1│
│                                                  │                         │
│                                                  │ Pool     08:00 → 17:00  │
│                                                  │          M T W T F · ·  │
│                                                  │          Heater · 82°F  │
│                                                  │ Cleaner  10:00 → 12:00  │
│                                                  │          M · W · F · ·  │
│                                                  │ Lights   19:00 → 23:00  │
│                                                  │          every day      │
│                                                  │                         │
│                                                  │ + New schedule          │
└──────────────────────────────────────────────────┴─────────────────────────┘

 Editor (replaces the list inside the pane):
┌ ← Schedules            Pool · Recurring   ✕ ┐
│ ● Unsaved changes                           │
│ Circuit     [ Pool              ▾]          │
│ Start       [08:00]   Stop  [18:00] ●       │  <- ● marks a changed field
│ Days        (M)(T)(W)(T)(F)( S)( S)         │
│ Heat mode   [ Heater            ▾]          │  (pool/spa circuits only)
│ [x] Set heat set point to  [ 82 ]°F         │
│                                             │
│ Delete…                  Cancel  [ Save ]   │
└─────────────────────────────────────────────┘
```

## Goals

1. List every recurring and run-once schedule on the controller, with
   circuit name, start and stop times, days, and the heat settings for
   pool and spa schedules.
2. Edit any schedule's circuit, start and stop time, days, heat mode and
   heat set point. Mark what changed, and save it only on Save.
3. Create recurring and run-once schedules.
4. Delete schedules.
5. Report an operation as succeeded only once the controller has the
   change, and as failed only when it doesn't.
6. Keep the list current when schedules change somewhere else (another
   app or the panel) while this app is connected.

## Non-goals

- Egg timers and circuit run times (`setCircuitRuntimeById`).
- Renaming circuits, and pump speed, chemistry or chlorinator settings.
- Changing the kind of an existing schedule. A schedule stays recurring
  or run-once. To switch, create a new one and delete the old one.
- Bulk edits ("Save all"). Each Save writes one schedule.

## Anti-goals (failures even if it "works")

- Leaving blank, half-created schedules on the controller.
- Showing a false error for a change the controller accepted, or a false
  success for one it didn't.
- Silently throwing away the user's unsaved edits.
- Slowing or interrupting the dashboard's live updates while the pane is
  open.

## Approaches considered

- **A. Editable cards, each with its own Save.** Every schedule is a card
  you edit in place, and each card saves on its own. It shows changes in
  context, but gets long with many schedules.
- **B. A list plus an edit form (chosen).** The list has one compact row
  per schedule, and clicking a row opens an editor with Save and Cancel.
  The list is easy to scan, and only one schedule is edited at a time.
  The cost is one extra click per edit.
- **C. Edit everything, then "Save all".** Rejected. One save becomes
  several controller writes, which can fail partway, and the controller's
  inconsistent confirmations (below) make that half-saved state hard to
  report.

The user picked B.

## Constraints found in node-screenlogic 2.1.1

These shape the service layer, and the builder must handle each one.

1. **Writes sometimes confirm through a different message.** For add, set
   and delete, the controller sometimes replies with a generic
   `scheduleChanged` message (12501) instead of the specific
   acknowledgement. The library's `*Async` promise waits only for the
   specific one, so it rejects after `netTimeout` (2.5 s) even though the
   write succeeded. When that happens, its `once` listener stays attached
   and the promise still rejects later.
2. **Concurrent requests of the same kind get each other's replies.** Each
   `*Async` call waits with `unit.once('<event>')`, and replies carry no
   request id. Fetching recurring (type 0) and run-once (type 1) at the
   same time would resolve both promises with the first reply. All
   schedule calls must run one at a time.
3. **Creating a schedule takes two calls.** `addNewScheduleEvent(type)`
   creates a blank schedule and returns its id. `setScheduleEventById`
   then fills it in. If the add confirms through `scheduleChanged`, no id
   comes back.
4. **Times use two formats.** Reads return `"HHMM"` strings (`"0800"`),
   and writes take minutes past midnight (`480`). The library does not
   convert between them.
5. **`flags` packs several things into bits.** Bit 0 is the kind (1 =
   run-once) and bit 1 means "apply `heatSetPoint`". Any other bits are
   undocumented.
6. **`heatCmd`** values are 0 off, 1 solar, 2 solar preferred, 3 heater
   or heat pump, and 4 don't change.
7. **`dayMask`** bits run Mon = 0x1 through Sun = 0x40.
8. **Circuit ids** use the same numbering (raw − 499) in schedules,
   equipment state and controller config. A schedule's `circuitId` can be
   looked up in the config's `circuitArray` for its name and its
   `function` (2 = pool, 1 = spa).
9. **`closeAsync()` removes every listener on the unit**, so a push
   subscription must be attached again on each `connect()`. The
   equipment state dispatcher already works this way.

## Design

### Shared helpers: `src/schedules.js` (new, pure)

The service (Node, via preload) and the renderer (bundled by esbuild) both
use these. Add the file to `package.json` `build.files`, because preload
requires it at runtime.

- Time conversion: `"HHMM"` ↔ minutes, and minutes ↔ the `"HH:MM"` value
  of `<input type="time">`.
- Days: `dayMask` ↔ a list of day keys, and a short label ("Weekdays",
  "Every day", "M · W · F").
- Flags: `isRunOnce(flags)`, `appliesSetPoint(flags)`, and
  `withFlags(oldFlags, { runOnce, applySetPoint })`, which keeps bits it
  doesn't know about.
- `normalizeSchedule(raw)` converts a library schedule to the app's shape:
  `{ id, runOnce, circuitId, start, stop, dayMask, flags, heatCmd,
  heatSetPoint }`, with `start` and `stop` in minutes.
- `toSetArgs(schedule)` builds the argument list for
  `setScheduleEventById`.
- `sameSchedule(a, b)` checks a write by reading it back. It compares
  only the fields the user controls, because the controller may rewrite
  the ones it ignores. Those fields are circuit, start, stop (recurring
  only: the egg timer sets a run-once stop), `dayMask` and the run-once
  bit. For pool and spa schedules it also compares
  `heatCmd` and the set point flag, plus `heatSetPoint` when that flag
  is set. If the real controller still reports mismatches, narrow the
  comparison further rather than report false errors.
- Draft helpers for the editor: `draftFrom(schedule)`, `changedFields(draft,
  original)`, `validate(draft)`, and `scheduleFrom(draft, original)`.
- `defaultsForNew(runOnce, { circuits, today })` gives the starting values
  for a new schedule (see "Calls left to the builder").

### Service: `src/screenlogic-service.js`

Add a schedule layer on top of the existing thin wrappers. Keep the thin
wrappers as they are.

- **A queue.** All the new schedule functions below run through one
  promise chain, so only one schedule request is ever in flight
  (constraint 2). Each public function is **one** queue entry covering
  all of its steps. For example, a create's read, add, set, read-back
  and rollback run together, so a refresh can't land between the add
  and the set and show a blank schedule.
- **`writeSchedule(call)`** waits for the library promise *or* the next
  `scheduleChanged` event, whichever comes first (constraint 1). It
  removes its own `scheduleChanged` listener when done. It attaches a
  no-op `catch` to the library promise, so a late timeout doesn't become
  an unhandled rejection.
- **`listSchedules()`** fetches type 0, then type 1, and returns `{
  recurring, runOnce }` as normalized schedules.
- **`saveSchedule(schedule)`** writes the schedule, then reads that kind
  back and confirms the stored copy with `sameSchedule`. If they don't
  match, it reads once more after a short pause (about 500 ms), in case
  the controller hadn't applied the write yet. If they still don't match,
  it throws. It returns the stored schedule.
- **`createSchedule(runOnce, fields)`** reads the current list for that
  kind, then adds a schedule. The new id comes from the acknowledgement.
  If the add confirmed through `scheduleChanged` instead, the id is the
  one in a fresh read that wasn't in the earlier list. It then saves the
  fields to that id as `saveSchedule` does. If the save fails, it deletes
  the blank schedule on a best-effort basis (anti-goal: no blank
  leftovers) and rethrows the original error.
- **`deleteSchedule(id, runOnce)`** deletes, then reads back to confirm
  the id is gone.
- **`subscribeSchedulesChanged` / `unsubscribeSchedulesChanged`** pass the
  controller's `scheduleChanged` push messages to subscribers. This uses
  the same dispatcher pattern as equipment state, attached again in
  `connect()` (constraint 9). A failing subscriber must not stop the
  others.

### Preload: `preload.js`

Expose `listSchedules`, `saveSchedule`, `createSchedule`, `deleteSchedule`
and `onSchedulesChanged(callback) → unsubscribe`. Each wrapper passes
exactly the arguments it names, as the existing ones do. Add the new
names to `EXPECTED_API` in `test/preload.test.js`.

### Renderer: `renderer.js` and `index.html`

- **Header:** a calendar SVG button at the right end of `header-stats`,
  after the outside temperature and behind a divider. It looks active
  while the pane is open, and its `aria-label` is "Schedules".
- **`SchedulesPane` component:** it stays mounted while the dashboard is
  showing and is hidden with CSS when closed. That way an open editor
  and its unsaved draft survive closing and reopening the pane. It
  slides in with a CSS transform, over a dimmed backdrop, and its width
  is `min(440px, 100vw)`.
- **Loading:** fetch the list when the pane first opens, again on every
  later open, and whenever `onSchedulesChanged` fires. Repeated pushes
  should trigger a single fetch, so debounce them by about 300 ms. A
  refresh replaces the list but never the open draft.
- **List view:** tabs for Recurring and Run once, with counts. Rows are
  sorted by start time. Each row shows the circuit name, `start → stop`
  (with "+1 day" if it ends after midnight), a day label, and, for pool
  and spa, the heat mode and set point when one applies. The row being
  edited carries the "Unsaved" marker while its draft is dirty. "+ New
  schedule" opens the editor with defaults for the current tab. There's
  an empty state for each tab, plus loading and error states with a
  Retry button.
- **Editor view:**
  - Fields: circuit (select), start and stop (`<input type="time">`),
    and days (seven toggle chips). A run-once schedule has no stop input;
    in its place the editor says how long the circuit's egg timer runs it
    ("Runs 12 h, set by the circuit's egg timer.").
  - Pool and spa circuits also get a heat mode select and a set point.
    The heat modes come from the existing `getHeatModes()` plus "Don't
    change". The set point has a checkbox, "Set heat set point to",
    which maps to flag bit 1, and a number from 40–104 °F as in
    `BodyCard`.
  - Changed fields are marked, and an "Unsaved changes" banner shows
    while the draft differs from the original.
  - Save is enabled only when the draft is dirty and valid. It shows a
    busy state while saving, and on success the editor returns to the
    list.
  - Cancel discards the draft and returns to the list. So does ←, after
    an inline "Discard changes?" confirmation if the draft is dirty.
  - "Delete…" asks for confirmation inline. This button doesn't appear
    for a schedule that hasn't been saved yet.
  - Errors show inline above the buttons, and the draft is kept so the
    user can retry.
- **Circuits offered:** names come from the controller config's
  `circuitArray` (the same source the dashboard uses). Circuits with
  `interface === 5` are left out, as on the dashboard. The circuit an
  existing schedule uses is always included, even if it would otherwise
  be filtered out.
- **Saving keeps what the user didn't touch.** Non-pool/spa schedules
  keep their stored `heatCmd`, `heatSetPoint` and flag bit 1, and unknown
  flag bits are always kept. When the set point checkbox is off, the
  stored `heatSetPoint` is kept. If a stored `heatCmd` isn't among the
  modes this system offers, it's still shown as an option.
- **After any successful write**, the list is fetched again.
- **No push updates:** if the controller refused `addClient`, no
  `scheduleChanged` push arrives. The list then refreshes only when the
  pane opens and after the app's own writes.

### Driver: `.claude/skills/run-screenlogic-electron/`

Schedule writes change the controller's configuration, so treat them like
equipment commands. `saveSchedule`, `createSchedule` and `deleteSchedule`
need `--confirm` in `api`, and so do clicks on the editor's Save and
Delete controls. Document this in `SKILL.md`. `listSchedules` stays
read-only.

## Testing

- `test/schedules.test.js`: time and day conversions both ways, flag
  handling (unknown bits kept), normalizing, `sameSchedule`, draft dirty
  and validation rules, and defaults.
- `test/screenlogic-service.test.js`, with the library unit's schedule
  methods and events mocked:
  - The queue runs requests one at a time.
  - A write confirmed by `scheduleChanged` resolves, and the library's
    later timeout doesn't cause an unhandled rejection.
  - Read-back mismatches are retried and then reported as errors.
  - `createSchedule` finds the new id by diffing the lists after a
    `scheduleChanged` confirmation, and deletes the blank schedule when
    the save fails.
  - `deleteSchedule` confirms by reading back.
  - The push subscription survives a reconnect.
- `test/preload.test.js`: the new API names.
- Manual check against the real controller with the driver. Opening the
  pane and reading schedules is safe. Create, edit and delete change the
  user's pool schedules, so run them only with the user's go-ahead, on a
  throwaway schedule that is deleted afterwards.

## Calls left to the builder (marked as the designer's calls)

- **Defaults for a new schedule:**
  - Circuit: the pool circuit if there is one, otherwise the first
    circuit offered.
  - Times: 08:00 → 10:00.
  - Days: every day for recurring, and today (this computer's local
    date) for run-once.
  - Heat: "Don't change" (`heatCmd` 4) with flag bit 1 cleared.
  - Set point: the matching body's current set point, or 80.
- **Validation:** at least one day must be selected, and start can't
  equal stop (recurring only; a run-once schedule needs only a start). A stop earlier than the start is allowed and means the
  schedule ends after midnight.
- **Deleted elsewhere:** if the schedule being edited disappears from a
  refreshed list, the editor says "This schedule was deleted on the
  controller", disables Save, and keeps Cancel.
- **Controller limits:** if the controller refuses to add another
  schedule, its error appears in the editor like any other error. The
  app doesn't hard-code a maximum.
- **Temperatures are °F**, as everywhere else in the app.
- Exact styling, icons and animation timing, following the existing CSS
  variables and card look.
