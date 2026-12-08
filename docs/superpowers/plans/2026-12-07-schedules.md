# Schedules Pane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** List, edit, create and delete the controller's recurring and run-once schedules from a slide-in overlay, opened by a calendar icon in the header.

**Architecture:** Pure helpers in `src/schedules.js` handle the format conversions, the draft logic and validation, and are shared by the service and the renderer. `src/screenlogic-service.js` adds a schedule layer on top of node-screenlogic: requests run one at a time, a write counts as confirmed by either acknowledgement, and every write is checked by reading it back. `preload.js` exposes that layer to the page. A new `src/schedules-pane.js` holds the React overlay, with its list and editor views. `renderer.js` mounts it and adds the header button.

**Tech Stack:** Electron 45, React 19 (bundled by esbuild via `scripts/build-renderer.js`), node-screenlogic 2.1.1, Jest 30.

**Spec:** `docs/superpowers/specs/2026-12-07-schedules-design.md`

## Global Constraints

- Node in a non-interactive shell: `export PATH="$(ls -d ~/.nvm/versions/node/*/bin | sort -V | tail -1):$PATH"` before `npm`/`node`.
- `npm test` must stay green (baseline: 6 suites, 97 tests).
- The page has no Node access. The renderer reaches the controller only through `window.screenlogic`, and each preload wrapper passes exactly the arguments it names.
- Every schedule call from the service layer goes through the single queue (spec constraint 2).
- Unknown `flags` bits are always preserved. Bit 0 = run-once (`0x1`) and bit 1 = apply set point (`0x2`).
- `heatCmd`: 0 Off, 1 Solar, 2 Solar Preferred, 3 Heater, 4 Don't change. Set point range: 40–104 °F.
- `dayMask`: Mon `0x1`, Tue `0x2`, Wed `0x4`, Thu `0x8`, Fri `0x10`, Sat `0x20`, Sun `0x40`.
- Reads give times as `"HHMM"`, writes take minutes past midnight, and `<input type="time">` uses `"HH:MM"`.
- Pool circuit = `function === 2` (body 0), and spa circuit = `function === 1` (body 1). Circuits with `interface === 5` are hidden unless a schedule already uses them.
- Styling uses the existing CSS variables in `index.html` (`--bg-secondary`, `--accent`, `--radius-md`, …).
- The app controls real equipment. Never call schedule writes against the real controller without the user's explicit go-ahead.

## Review Focus

1. **A schedule references a circuit that's missing from the config**, or one that's hidden (interface 5). The row shows `Circuit <id>` or the hidden name, and the editor still offers that circuit. Pinned by a `circuitOptions` test in Task 1.
2. **An overnight schedule** (stop before start, e.g. 22:00 → 02:00). The row shows `22:00 → 02:00 +1 day`, and the editor saves it without a validation error. Pinned by `formatRange` and `validate` tests in Task 1.
3. **A refresh arrives while the editor is open.** If the draft is clean, the editor follows the refreshed values. If it's dirty, the user's draft is kept. If the schedule is gone, the editor shows the "deleted on the controller" notice. Pinned by `rebaseEditor` tests in Task 1.
4. **The controller's confirmation arrives late.** A `scheduleChanged` push from an earlier write can confirm the next write early, so a read-back shows stale data. The service re-reads once after 500 ms before it reports an error. Pinned by the retry test in Task 2.
5. **The pane is closed while a save is still in flight.** The result must still land: the editor returns to the list (or shows the error) for the next time the pane opens, and React must not warn about state updates. The pane stays mounted, so this is covered by the manual check in Task 6, step 3.

---

### Task 1: Shared schedule helpers

**Files:**
- Create: `src/schedules.js`
- Create: `test/schedules.test.js`
- Modify: `package.json` (`build.files`: add `"src/schedules.js"`, since preload loads it at runtime through the service)

**Interfaces:**
- Consumes: nothing.
- Produces (all named exports of `src/schedules.js`; CommonJS, no React or Electron):
  - Constants: `DAY_KEYS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']` (bit `1 << i`), `ALL_DAYS = 0x7f`, `FLAG_RUN_ONCE = 0x1`, `FLAG_APPLY_SET_POINT = 0x2`, `HEAT_CMD_DONT_CHANGE = 4`, `SET_POINT_MIN = 40`, `SET_POINT_MAX = 104`.
  - `type Schedule = { id: number, runOnce: boolean, circuitId: number, start: number, stop: number, dayMask: number, flags: number, heatCmd: number, heatSetPoint: number }`. `start` and `stop` are minutes past midnight.
  - `type Draft = { circuitId: number, start: string /* "HH:MM" */, stop: string, dayMask: number, heatCmd: number, applySetPoint: boolean, heatSetPoint: number }`
  - `type CircuitOption = { id: number, name: string, bodyIndex: 0 | 1 | null }`
  - `hhmmToMinutes(hhmm: string): number`, `minutesToTime(min: number): string` ("HH:MM"), `timeToMinutes(time: string): number`
  - `dayBitForDate(date: Date): number`
  - `daysLabel(dayMask: number): string`
  - `formatRange(start: number, stop: number): string`
  - `withFlags(flags: number, { runOnce: boolean, applySetPoint: boolean }): number`
  - `normalizeSchedule(raw: SLScheduleDatum, runOnce: boolean): Schedule`
  - `toSetArgs(s: Schedule): [id, circuitId, start, stop, dayMask, flags, heatCmd, heatSetPoint]`
  - `sameSchedule(expected: Schedule, stored: Schedule, isBody: boolean): boolean`
  - `circuitOptions(circuitArray: Array<{circuitId, name, function, interface}> | undefined, usedIds: number[]): CircuitOption[]`
  - `heatOptions(heatModes: Array<{value, name}>, current: number): Array<{value, name}>`
  - `draftFrom(s: Schedule): Draft`
  - `changedFields(draft: Draft, original: Draft): string[]` (Draft keys that differ)
  - `validate(draft: Draft): string[]` (user-facing messages; `[]` means valid)
  - `scheduleFrom(draft: Draft, base: { id: number | null, runOnce: boolean, flags: number }): Schedule`
  - `defaultsForNew({ runOnce: boolean, options: CircuitOption[], today: Date, setPoints: [number?, number?] }): Draft`
  - `rebaseEditor(editor: { id: number, original: Draft, draft: Draft }, refreshed: Schedule[]): { original: Draft, draft: Draft, deleted: boolean }`
  - `sortByStart(list: Schedule[]): Schedule[]` (new array)

- [ ] **Step 1: Write the failing tests** in `test/schedules.test.js`. One `describe` per export, covering at least these assertions:

```js
const s = require('../src/schedules');
const raw = { scheduleId: 3, circuitId: 6, startTime: '0800', stopTime: '1730', dayMask: 0x1f, flags: 0x4, heatCmd: 3, heatSetPoint: 84, days: [] };

expect(s.hhmmToMinutes('0800')).toBe(480);
expect(s.hhmmToMinutes('2359')).toBe(1439);
expect(s.minutesToTime(65)).toBe('01:05');
expect(s.timeToMinutes('17:30')).toBe(1050);
expect(s.dayBitForDate(new Date(2026, 11, 7))).toBe(0x1);   // Monday
expect(s.dayBitForDate(new Date(2026, 11, 13))).toBe(0x40); // Sunday
expect(s.daysLabel(0x7f)).toBe('Every day');
expect(s.daysLabel(0x1f)).toBe('Weekdays');
expect(s.daysLabel(0x60)).toBe('Weekends');
expect(s.daysLabel(0x15)).toBe('Mon · Wed · Fri');
expect(s.formatRange(480, 1050)).toBe('08:00 → 17:30');
expect(s.formatRange(1320, 120)).toBe('22:00 → 02:00 +1 day');
expect(s.withFlags(0x4, { runOnce: true, applySetPoint: true })).toBe(0x7);   // unknown bit 0x4 kept
expect(s.withFlags(0x7, { runOnce: false, applySetPoint: false })).toBe(0x4);
expect(s.normalizeSchedule(raw, false)).toEqual({ id: 3, runOnce: false, circuitId: 6, start: 480, stop: 1050, dayMask: 0x1f, flags: 0x4, heatCmd: 3, heatSetPoint: 84 });
expect(s.toSetArgs(s.normalizeSchedule(raw, false))).toEqual([3, 6, 480, 1050, 0x1f, 0x4, 3, 84]);
```

  More tests in the same file:
  - **`sameSchedule`:**
    - A non-body schedule ignores `heatCmd`, `heatSetPoint` and flag bit 1.
    - A body schedule compares `heatCmd` and bit 1.
    - `heatSetPoint` counts only when bit 1 is set.
    - A different circuit, start, stop, `dayMask` or bit 0 is always a mismatch.
  - **`circuitOptions`:**
    - `[{circuitId:6,name:'Pool',function:2,interface:0},{circuitId:1,name:'Spa',function:1,interface:1},{circuitId:9,name:'Aux Hidden',function:0,interface:5}]` with `usedIds=[]` gives Pool (`bodyIndex 0`) and Spa (`bodyIndex 1`), with no Aux Hidden.
    - With `usedIds=[9, 42]` it also includes `{id:9,name:'Aux Hidden',bodyIndex:null}` and `{id:42,name:'Circuit 42',bodyIndex:null}` (Review Focus 1).
    - An `undefined` circuitArray with `usedIds=[7]` gives `[{id:7,name:'Circuit 7',bodyIndex:null}]`.
  - **`heatOptions`:** `heatOptions([{value:0,name:'Off'},{value:3,name:'Heater'}], 4)` returns `Off, Heater, Don't change`. With `current=1` it appends `{value:1,name:'Solar'}`, so a stored mode stays selectable.
  - **`draftFrom`, `changedFields`, `scheduleFrom`:**
    - `draftFrom` gives `"08:00"`/`"17:30"`, `applySetPoint` from bit 1, and `heatSetPoint` as stored.
    - `changedFields` returns `[]` for an untouched draft and `['stop']` after changing only stop.
    - `scheduleFrom(draftFrom(x), {id:x.id, runOnce:x.runOnce, flags:x.flags})` deep-equals `x`. This is the round trip.
  - **`validate`:**
    - `dayMask 0` gives `["Pick at least one day."]`.
    - start === stop gives `["Start and stop can't be the same time."]`.
    - `applySetPoint` with `heatSetPoint 120` gives `["Set point must be 40–104°F."]`.
    - Overnight (`start '22:00'`, `stop '02:00'`) gives `[]` (Review Focus 2).
  - **`defaultsForNew`:**
    - Recurring with Pool among the options gives `circuitId` = Pool, `'08:00'`, `'10:00'`, `dayMask 0x7f`, `heatCmd 4`, `applySetPoint false`, `heatSetPoint` = `setPoints[chosen.bodyIndex]` (here `setPoints[0]`).
    - When the first option is the spa and there's no pool, it uses `setPoints[1]`.
    - Run-once on `new Date(2026, 11, 7)` gives `dayMask 0x1`.
    - Without a pool option it uses the first option.
    - With no set point it uses 80.
  - **`rebaseEditor`** (Review Focus 3):
    - A clean draft whose schedule changed upstream gets the new values in both `original` and `draft`, with `deleted:false`.
    - A dirty draft keeps the user's `draft` and the old `original`.
    - An id missing from `refreshed` gives `deleted:true`, with the draft kept.
  - **`sortByStart`:** sorts by `start`, then by `id`, and doesn't mutate its input.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx jest test/schedules.test.js`
Expected: FAIL with `Cannot find module '../src/schedules'`

- [ ] **Step 3: Implement `src/schedules.js`** with the exports above. Start it with a header comment like `src/renderer-state.js` has ("Pure helpers … used by the service and the renderer"). In `daysLabel`, the special labels apply only to exact masks. Anything else joins the `DAY_KEYS` names with `' · '`. `dayBitForDate` maps `getDay()` (Sun = 0) to bit `(getDay() + 6) % 7`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx jest test/schedules.test.js`, then `npm test`
Expected: all pass (the full suite is still green)

- [ ] **Step 5: Commit**

```bash
git add src/schedules.js test/schedules.test.js package.json
git commit -m "feat(schedules): add shared schedule format and draft helpers"
```

---

### Task 2: Service schedule layer

**Files:**
- Modify: `src/screenlogic-service.js` (new functions after the existing schedule wrappers, a dispatcher attached in `connect()`, new exports)
- Test: `test/screenlogic-service.test.js` (new `describe('schedules', …)`)

**Interfaces:**
- Consumes: `normalizeSchedule`, `toSetArgs`, `sameSchedule` from Task 1.
- Produces (exported from the service):
  - `listSchedules(): Promise<{ recurring: Schedule[], runOnce: Schedule[] }>`
  - `saveSchedule(schedule: Schedule, isBody: boolean): Promise<Schedule>` (the stored copy)
  - `createSchedule(schedule: Omit<Schedule,'id'> & { id?: null }, isBody: boolean): Promise<Schedule>` (the kind comes from `schedule.runOnce`)
  - `deleteSchedule(id: number, runOnce: boolean): Promise<void>`
  - `subscribeSchedulesChanged(cb: () => void): void`, `unsubscribeSchedulesChanged(cb): void`
  - `scheduleTiming = { readBackRetryMs: 500 }` (mutable, so tests can set it to 0)
- Internal (not exported): `enqueue(fn)`, a single promise chain where a failed entry doesn't block later ones, and `writeSchedule(call: () => Promise): Promise<result | undefined>`.

Behavior that is decided, not left open:
- `listSchedules` reads type 0, then type 1, sequentially, in **one** queue entry.
- **`writeSchedule`** registers `screenlogic.once('scheduleChanged', h)` before it calls `call()`.
  - It resolves on whichever settles first, the library promise or `h`. It resolves `undefined` when `h` wins.
  - It removes `h` when the library promise wins.
  - It always attaches `.catch(() => {})` to the library promise.
  - It rejects only if the library promise rejects first.
- **Read-back:** after a write, read that kind's list. If the check fails, wait `scheduleTiming.readBackRetryMs` and read once more. If it still fails, throw.
- **`createSchedule`** steps, all in one queue entry:
  1. `before = read(kind)`.
  2. `res = writeSchedule(add(kind))`.
  3. `id = typeof res?.val === 'number' ? res.val : the single id in read(kind) that's not in before`. If there's no single new id, throw `Couldn't find the new schedule on the controller.`
  4. Write the fields to `id` and read back as in save.
  5. If step 4 fails, `deleteScheduleEventByIdAsync(id)` (errors ignored), then rethrow the step-4 error.
- **Error messages:**
  - A save mismatch: `The controller didn't keep the change. Try again.`
  - A delete still present: `The controller didn't delete the schedule. Try again.`
  - Library errors pass through unchanged.
- **`scheduleChanged` push:** handled by a `dispatchSchedulesChanged` function attached the same way as `dispatchEquipmentState` (`attachSchedulesChangedDispatcher()` called from `connect()` and from `subscribeSchedulesChanged`). Subscribers are called inside try/catch with `console.error`.

- [ ] **Step 1: Write the failing tests** in `test/screenlogic-service.test.js`, inside `describe('schedules')`. Set `beforeEach(() => { service.scheduleTiming.readBackRetryMs = 0; })`. Mock `ScreenLogic.screenlogic.schedule.*Async` with `jest.spyOn`. Write the tests below; each name is followed by what it checks.
  - `listSchedules reads recurring, then run-once, and normalizes both`
    - `getScheduleDataAsync` is called with `(0)` and then `(1)`, and the second call happens only after the first resolves. Use controllable promises.
    - The result is `{ recurring: [normalized], runOnce: [normalized with runOnce:true] }`.
  - `schedule requests run one at a time`
    - Start `listSchedules()` and `deleteSchedule(3, false)` together.
    - `deleteScheduleEventByIdAsync` is not called until both list reads have resolved.
  - `a failed request does not block the next one`
    - The first `listSchedules` rejects. A second call still resolves.
  - `saveSchedule sends the set arguments and returns the stored copy`
    - `setScheduleEventByIdAsync` is called with `...toSetArgs(s)`. The read-back returns `s` in "HHMM" form. The call resolves to the normalized `s`.
  - `a write confirmed by scheduleChanged succeeds and its late timeout is swallowed`
    - The library promise is rejected manually after `ScreenLogic.screenlogic.emit('scheduleChanged')`.
    - The save resolves.
    - A `process.on('unhandledRejection', spy)` handler is never called (remove it in `finally`).
    - `ScreenLogic.screenlogic.listenerCount('scheduleChanged')` is back to its pre-test value.
  - `saveSchedule re-reads once, then reports a mismatch` (Review Focus 4)
    - The first read-back is stale and the second matches, so the save resolves.
    - In a separate case, both reads are stale, so the save rejects with `The controller didn't keep the change. Try again.`
    - `getScheduleDataAsync` is called exactly twice.
  - `createSchedule uses the id from the add acknowledgement`
    - `addNewScheduleEventAsync` resolves `{ val: 7 }`, and the set is called with id 7.
  - `createSchedule finds the new id by comparing lists when the add is confirmed by scheduleChanged`
    - The add never resolves, and `emit('scheduleChanged')` fires instead.
    - The before list has ids `[1, 2]`, and the after list has `[1, 2, 5]`, so the set is called with id 5.
  - `createSchedule deletes the blank schedule when filling it in fails`
    - The set rejects `new Error('time out waiting for set schedule response')`.
    - `deleteScheduleEventByIdAsync(7)` is called, and the create rejects with that same error.
  - `deleteSchedule confirms the schedule is gone`
    - It resolves when the read-back lacks the id.
    - It rejects with `The controller didn't delete the schedule. Try again.` when the id is still there after the retry.
  - `schedulesChanged subscribers are notified until they unsubscribe, and again after a reconnect`
    - Mirror the existing equipment state subscription tests, including the throwing-subscriber case.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx jest test/screenlogic-service.test.js -t schedules`
Expected: FAIL (`service.listSchedules is not a function`, …)

- [ ] **Step 3: Implement the functions above** in `src/screenlogic-service.js`. Add a short comment above `writeSchedule` explaining constraint 1, and one above the queue explaining constraint 2. Those are the non-obvious whys.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test`
Expected: all pass

- [ ] **Step 5: Commit**

```bash
git add src/screenlogic-service.js test/screenlogic-service.test.js
git commit -m "feat(schedules): serialized, read-back-verified schedule service"
```

---

### Task 3: Preload bridge

**Files:**
- Modify: `preload.js` (inside `exposeInMainWorld`)
- Test: `test/preload.test.js` (`mockService`, `EXPECTED_API`, new tests)

**Interfaces:**
- Consumes: the Task 2 service functions.
- Produces, on `window.screenlogic`:
  - `listSchedules()`
  - `saveSchedule(schedule, isBody)`
  - `createSchedule(schedule, isBody)`
  - `deleteSchedule(id, runOnce)`
  - `onSchedulesChanged(callback) → unsubscribe`, in the same shape as `onEquipmentStateUpdate`

- [ ] **Step 1: Write the failing tests.**
  - Add the five names to `EXPECTED_API` and the service mocks to `mockService`.
  - Extend `wrappers pass only the arguments they name` so that `saveSchedule(s, true, 'extra')` reaches the service as `(s, true)`.
  - Add `subscribes and unsubscribes schedule change updates`, mirroring the equipment state test.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx jest test/preload.test.js`
Expected: FAIL on `exposes only the functions the renderer uses`

- [ ] **Step 3: Add the five wrappers to `preload.js`.**

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test`
Expected: all pass

- [ ] **Step 5: Commit**

```bash
git add preload.js test/preload.test.js
git commit -m "feat(schedules): expose schedule calls to the page"
```

---

### Task 4: Header button and the pane's list view

**Files:**
- Create: `src/schedules-pane.js` (React, bundled into `out/renderer.js`; not added to `build.files`)
- Modify: `renderer.js` (state `schedulesOpen`, header button, mount `SchedulesPane`)
- Modify: `index.html` (`<style>`: header button and pane/list CSS)

**Interfaces:**
- Consumes: Task 1 helpers, and `window.screenlogic.listSchedules` and `onSchedulesChanged` from Task 3.
- Produces: `SchedulesPane({ open: boolean, onClose: () => void, circuitArray, heatModes: Array<{value,name}>, setPoints: [number?, number?] })`, the module's only export.
  - `renderer.js` passes `circuitArray = controllerConfigRef.current?.circuitArray ?? configRef.current?.circuitArray`, `heatModes = bodies[0].heatModes`, and `setPoints = [bodies[0]?.setPoint, bodies[1]?.setPoint]`.

Decided UI details:
- **Header button** (`.header-schedules-btn`, `aria-label="Schedules"`, `aria-pressed` = open):
  - It's the last item in `.header-stats`, after a `header-divider` that follows the outside temperature.
  - The icon is an inline SVG calendar: a 24×24 viewBox, a stroke rect body, two top ring lines and a header line, `currentColor`, in the same style as the standby clock icon.
  - It uses `--accent` while open.
- **Pane** (`.schedules-backdrop` + `aside.schedules-pane`, `role="dialog"`, `aria-label="Schedules"`):
  - It's always rendered once the dashboard shows. Closed, it has `transform: translateX(100%)` and `visibility: hidden`. Open, it has `transform: none` with `transition: transform var(--transition-med)`.
  - Its width is `min(440px, 100vw)`, its height is the full viewport, and it's `position: fixed; right: 0; top: 0`.
  - The backdrop is a fixed full-screen `rgba(0,0,0,0.45)` that's visible only while open. Clicking it calls `onClose`.
  - Esc calls `onClose`. The listener is attached only while the pane is open.
- **Header row:** the title "Schedules" and a ✕ button (`aria-label="Close schedules"`).
- **Tabs:** "Recurring (n)" and "Run once (n)" as `role="tab"` buttons. The selected tab is kept in pane state.
- **Rows:**
  - Each row is a `button.schedule-row`, sorted with `sortByStart`.
  - It shows the circuit name (from `circuitOptions`), `formatRange`, and `daysLabel`.
  - For a body circuit whose `heatCmd !== 4`, it adds `<mode name>` from `heatOptions`, plus ` · <sp>°F` when bit 1 is set.
  - The row of the schedule being edited shows a `● Unsaved` badge while its draft is dirty.
- **Other list states:**
  - Empty: "No recurring schedules." or "No run-once schedules."
  - Loading: the existing `Spinner`.
  - Error: the message plus a Retry button.
- **"+ New schedule"** sits below the list. Its handler is wired in Task 5.
- **Loading behavior:**
  - The list loads whenever `open` turns true.
  - `onSchedulesChanged` is subscribed for the pane's lifetime. A push triggers a reload only while open, debounced 300 ms.
  - All state setters are guarded by a mounted ref.

- [ ] **Step 1: Build and existing tests as the baseline.** Run: `npm test && npm run build:renderer`. Expected: pass, and esbuild writes `out/renderer.js`.

- [ ] **Step 2: Implement the button, pane shell and list view** as decided above.

- [ ] **Step 3: Verify the bundle builds and the tests pass**

Run: `npm test && npm run build:renderer`
Expected: all pass, with no esbuild errors

- [ ] **Step 4: Check it read-only in the running app** (opening the pane and reading schedules changes nothing):

```bash
D=.claude/skills/run-screenlogic-electron/driver.mjs
node $D launch "click .header-schedules-btn" "wait .schedules-pane .schedule-row 8000" "ss schedules-list" "click-text Run once" "ss schedules-runonce" "eval document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))" "ss schedules-closed"
```

Expected:
- The screenshots show the calendar icon in the header and the pane sliding over the cards with recurring rows. They also show the run-once tab (rows or the empty state), and the pane closed after Esc.
- `node $D logs 40` shows no renderer errors.
- If no controller is reachable, report that and check against the error view instead.

- [ ] **Step 5: Commit**

```bash
git add src/schedules-pane.js renderer.js index.html
git commit -m "feat(schedules): calendar button and schedules list overlay"
```

---

### Task 5: Editor view: edit, create, delete

**Files:**
- Modify: `src/schedules-pane.js`
- Modify: `index.html` (editor CSS)

**Interfaces:**
- Consumes: the Task 1 helpers (`draftFrom`, `changedFields`, `validate`, `scheduleFrom`, `defaultsForNew`, `rebaseEditor`, `circuitOptions`, `heatOptions`, `DAY_KEYS`, `SET_POINT_MIN/MAX`, `HEAT_CMD_DONT_CHANGE`) and the Task 3 `saveSchedule`, `createSchedule` and `deleteSchedule`.
- Produces: no new exports.
  - Editor state lives in the pane as `editor: null | { id: number | null, runOnce, flags, original: Draft, draft: Draft, deleted: boolean, busy: false | 'save' | 'delete', error: string | null, confirm: null | 'discard' | 'delete' }`.
  - `id === null` means a new schedule.

Decided UI details:
- **Opening the editor.** Clicking a row sets `editor` from `draftFrom(schedule)`. "+ New schedule" uses `defaultsForNew({ runOnce: tab === 'runOnce', options, today: new Date(), setPoints })`. The editor replaces the list inside the pane.
- **Header:**
  - The left side has a `← Schedules` back button.
  - The title is `<circuit name> · Recurring|Run once`, or `New recurring schedule` / `New run-once schedule` for a new one.
  - The ✕ button closes the pane and keeps `editor`.
- **Banners:**
  - `● Unsaved changes` shows while `changedFields(...).length > 0`.
  - `This schedule was deleted on the controller.` shows when `editor.deleted`.
- **Fields:**
  - Circuit `<select>` from `circuitOptions(circuitArray, [editor.original.circuitId])`.
  - Start and Stop `<input type="time">`.
  - Days are seven `button.day-chip` elements with `aria-pressed`, labeled M T W T F S S, with `title` = the full day name.
  - When the selected circuit's `bodyIndex !== null`: a Heat mode `<select>` from `heatOptions(heatModes, draft.heatCmd)`, and a checkbox "Set heat set point to" with a number input (min 40, max 104), disabled unless checked.
  - Each changed field's row gets `.field-changed`: an accent left border and a ● after its label.
- **Errors:** `validate` messages show under the fields. `editor.error` shows above the actions.
- **Actions** (`.schedule-editor-actions`):
  - `Delete…` (`button.schedule-delete`) is shown only when `id !== null`. Next to it are `Cancel` and `Save` (primary, `button.schedule-save`). The confirmation's `Delete` button is `button.schedule-delete-confirm`. The driver gates these class names.
  - Save is disabled when the draft is clean, has validation errors, is `deleted`, or is busy. While saving its label is "Saving…".
  - Save calls `saveSchedule(scheduleFrom(draft, editor), isBody)`, or `createSchedule(...)` when `id === null`. `isBody` is the selected option's `bodyIndex !== null`.
  - On success it clears `editor` and reloads the list. On failure it sets `editor.error` to `err.message` and keeps the draft.
  - `Delete…` sets `confirm: 'delete'`, which shows "Delete this schedule?" with `Delete` and `Keep`. Confirming calls `deleteSchedule(id, runOnce)`, then clears `editor` and reloads the list, the same way as success and failure above.
  - `Cancel` clears `editor`.
  - `←` clears `editor` when the draft is clean. When it's dirty, it shows "Discard changes?" with `Discard` and `Keep editing`.
- **On every list reload while `editor` is set with an id:** `setEditor(e => ({ ...e, ...rebaseEditor(e, list for e's kind) }))`.

- [ ] **Step 1: Implement the editor** as decided above, and its CSS in `index.html`.

- [ ] **Step 2: Verify the bundle builds and the tests pass**

Run: `npm test && npm run build:renderer`
Expected: all pass, with no esbuild errors

- [ ] **Step 3: Check it read-only in the running app.** Nothing in this step presses Save or Delete:

```bash
node $D "click .header-schedules-btn" "wait .schedule-row 8000" "click .schedule-row" "ss editor-clean" \
  "eval (() => { const i = document.querySelector('.schedules-pane input[type=time]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, '05:55'); i.dispatchEvent(new Event('input', { bubbles: true })); return i.value; })()" \
  "ss editor-dirty" "click-text ← Schedules" "ss editor-discard-prompt" "click-text Discard" "click-text + New schedule" "ss editor-new" "click-text Cancel" "ss back-to-list"
```

Expected:
- The screenshots show the editor with the schedule's values.
- After the change they show "● Unsaved changes", a marked Start field and Save enabled.
- They also show the discard prompt, the new-schedule defaults (Pool, 08:00 → 10:00, every day) and the list again. Delete is absent for the new schedule.

- [ ] **Step 4: Commit**

```bash
git add src/schedules-pane.js index.html
git commit -m "feat(schedules): edit, create and delete schedules"
```

---

### Task 6: Driver safety, docs, and live write check

**Files:**
- Modify: `.claude/skills/run-screenlogic-electron/driver.mjs` (`MUTATING_API` gets `saveSchedule`, `createSchedule` and `deleteSchedule`; `EQUIPMENT_CONTROLS` gets `.schedule-save, .schedule-delete-confirm`, so the two buttons that write need `--confirm`, while Cancel, Keep and `Delete…` (which only opens the confirmation) don't. Update the comments above both to say they also change controller settings.)
- Modify: `.claude/skills/run-screenlogic-electron/SKILL.md` (the safety paragraph and the `api` and `click` rows name schedule writes, and `api listSchedules` is listed as read-only)
- Modify: `README.md` (one Architecture bullet for `src/schedules.js` and `src/schedules-pane.js`)

- [ ] **Step 1: Make the driver and doc changes.**

- [ ] **Step 2: Verify the gating.** Run `node $D "api saveSchedule {} false"` with the app running. Expected: `api saveSchedule refused. This acts on the real pool equipment…`, with no call made.

- [ ] **Step 3: Live write check. Ask the user first; skip it if they decline.** With their go-ahead:
  1. Create a recurring schedule through the UI on a non-pool/spa circuit the user names: 03:00 → 03:05, one day, then Save with `--confirm`.
  2. Confirm it appears with `node $D "api listSchedules"`.
  3. Edit its stop time to 03:10 and Save. While a save is in flight, close the pane with Esc and reopen it (Review Focus 5). The list must show 03:10, with no error and no React warning in `logs`.
  4. Delete it, and confirm it's gone from `api listSchedules`.
  5. Report whether the controller confirmed through the specific acknowledgement or through `scheduleChanged` (`launch --dev` logs show the protocol trace).
  6. If the read-back reported false mismatches, narrow `sameSchedule` as the spec allows, add a test for the field the controller rewrote, and rerun.

- [ ] **Step 4: Full test run.** Run: `npm test`. Expected: all suites pass.

- [ ] **Step 5: Commit**

```bash
git add .claude/skills/run-screenlogic-electron README.md
git commit -m "chore(schedules): gate schedule writes in the driver and document the pane"
```
