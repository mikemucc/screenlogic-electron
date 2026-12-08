---
name: run-screenlogic-electron
description: Build, run, and drive the ScreenLogic pool-control Electron app on macOS. Use when asked to start or launch the app, take a screenshot of it, read the pool/spa state it shows, check a change in the running app, run a packaged build, or run its tests.
---

ScreenLogic is an Electron app that discovers a Pentair ScreenLogic controller
on the LAN and shows and controls the pool. Drive it with
`.claude/skills/run-screenlogic-electron/driver.mjs`. The driver starts the app
through macOS LaunchServices with a DevTools port, and each later call attaches
over CDP, acts, and detaches. The app keeps running between calls, so no REPL
or tmux is needed.

All paths are relative to the repo root. Verified on macOS (arm64) against a
real controller. The driver refuses to run on other platforms.

**The app controls real pool equipment.** Every switch, button, and slider on
the dashboard sends commands to the controller, and saving or deleting in
the Schedules pane changes the controller's schedules. Read freely. Ask the
user before anything that changes equipment or schedules; the driver refuses
those without `--confirm`.

## Setup

If `node`/`npm` are missing in a non-interactive shell (nvm is only loaded by
interactive shells), put nvm's newest Node on PATH:

```bash
export PATH="$(ls -d ~/.nvm/versions/node/*/bin | sort -V | tail -1):$PATH"
npm install
```

`playwright-core` is a devDependency. It needs no browser download: the driver
attaches to the app's own Chromium.

## Run (agent path)

Each argument is one command; quote commands that take arguments. Calls can
be split across invocations: the app stays up until `quit`.

```bash
D=.claude/skills/run-screenlogic-electron/driver.mjs
node $D launch state "ss dashboard"     # ~6 s: build, start, discover, connect
node $D "api getEquipmentState 0"       # raw controller state (read-only)
node $D quit                            # app disconnects from the controller, exits in ~160 ms
```

`launch` prints `launched source (pid …) - connected to <ip>:<port>`.
Screenshots and logs go to `$TMPDIR/screenlogic-driver/` (screenshots in
`shots/`; override with `SCREENSHOT_DIR`).

| command | what it does |
|---|---|
| `launch [--dev]` | build `out/renderer.js`, start the app from source, wait until it shows the dashboard or the error view |
| `launch-packaged <app>` | start a packaged `ScreenLogic.app` the same way |
| `status` | running or not, and which view is showing |
| `state` | the dashboard as JSON: temps, body power, heat mode, set point, every circuit on/off, lights, features |
| `ss [name]` | screenshot of the window |
| `text [css]` / `wait <css> [ms]` | read an element's text / wait for one |
| `eval <js>` | evaluate in the page and print JSON; promises are awaited |
| `api <fn> [json…] [--confirm]` | call `window.screenlogic.<fn>(…)`; `setCircuitState`, `setSetPoint`, `setHeatMode`, `sendLightCommand`, `cancelDelay`, `saveSchedule`, `createSchedule`, `deleteSchedule` need `--confirm`; `listSchedules` is read-only |
| `click <css> [--confirm]` / `click-text <text> [--confirm]` | DOM click; anything inside `.body-card` or the cleaner menu, and the schedule editor's Save and Delete confirmation, need `--confirm`. Opening the Schedules pane (`.header-schedules-btn`) and editing a draft are safe |
| `logs [n]` | tail the app's stdout/stderr |
| `windows` | list the app's pages |
| `quit` | close the window like a user and wait for the app to exit |

Controller protocol trace (every message to and from the controller):

```bash
node $D "launch --dev" "logs 40" quit
```

### Packaged build

`dist/` holds older local builds, so build into a temporary directory:

```bash
npm run build:renderer
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir --arm64 --publish never -c.directories.output="$TMPDIR/sl-dist"
node $D "launch-packaged $TMPDIR/sl-dist/mac-arm64/ScreenLogic.app" "ss packaged" quit
```

Check that the build is hardened and validly signed:

```bash
npx @electron/fuses read --app "$TMPDIR/sl-dist/mac-arm64/ScreenLogic.app" | grep -E 'RunAsNode|NodeOptions|NodeCliInspect'
codesign --verify --deep --strict "$TMPDIR/sl-dist/mac-arm64/ScreenLogic.app" && echo signature valid
```

## Test

```bash
npm test
```

## Run (human path)

```bash
npm run start:mac                                            # window opens
osascript -e 'tell application id "com.github.Electron" to quit'
```

## Gotchas

- **Playwright's `_electron.launch` cannot drive packaged builds.**
  `build/after-pack.js` turns off the `EnableNodeCliInspectArguments` fuse,
  and `_electron.launch` needs `--inspect`, so it times out after 20 s.
  Attaching over CDP (`--remote-debugging-port`) works for source and
  packaged builds alike, which is why the driver does that.
- **Local Network access belongs to whichever app starts Electron.** The
  README reports `connect EHOSTUNREACH` from terminal-spawned Electron. In one
  session here a terminal-spawned launch did connect, so it depends on the
  terminal's own permission. The driver launches through `open`, which makes
  Electron.app (or ScreenLogic.app) the app macOS asks about, whatever
  terminal you are in.
- **The page has no Node.** `eval` runs in the page, where `require` and
  `process` are undefined. The controller is reachable only through the 14
  functions on `window.screenlogic` (`eval Object.keys(window.screenlogic)`).
- **`api` arguments are split on whitespace**, so JSON arguments cannot
  contain spaces: `api getPumpStatus 1 0` works, a spaced JSON object does not.
- **Renderer logs exist only with `launch --dev`.** `main.js` forwards the
  page's console to stdout only when `NODE_ENV=development`, so after a plain
  `launch`, `logs` shows just the DevTools banner. `--dev` also opens a
  detached DevTools window.
- **One app at a time.** A second `launch` while one runs prints
  `already running` and does nothing; `quit` first.
- **The first launch after `npm install` downloads Electron.** Electron 45
  fetches its binary on first use, not at install. `launch` triggers that
  download, so the first run is slower.
- **`quit` goes through the app's real shutdown.** The window asks the
  preload to unregister from the controller (2 s limit) before closing. A
  `quit` that takes about 2 s means that handshake timed out.
