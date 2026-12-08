# screenlogic-electron

An attempt to build an electron based frontend for the screenlogic.

## Development

```sh
npm install
npm start                  # build the renderer bundle and run the app
npm run dev:mac            # run on macOS with development logging
npm test                   # run tests
```

`renderer.js` is bundled (with React) into `out/renderer.js` by
`npm run build:renderer`; the start, dev, and package scripts run it for you.

## Architecture

- `main.js` opens the window with `contextIsolation` on and
  `nodeIntegration` off, blocks navigation and new windows, and asks the
  renderer to disconnect from the controller before the window closes.
- `preload.js` loads `src/screenlogic-service.js` (which wraps
  `node-screenlogic`) and exposes the few functions the UI uses as
  `window.screenlogic` through `contextBridge`. Discovery and the controller
  connection run here, in the renderer process, because that is the path that
  finds local controllers on macOS.
- `renderer.js` is the React UI. The page has no Node access; it reaches the
  controller only through `window.screenlogic`.
- `src/schedules-pane.js` is the Schedules overlay (the calendar icon in the
  header): list, edit, create, and delete the controller's recurring and
  run-once schedules. `src/schedules.js` holds the schedule format and draft
  helpers it shares with the service. Schedule requests run one at a time,
  and every write is checked by reading it back from the controller.

On macOS, use `npm run start:mac` or `npm run dev:mac` instead of launching
Electron directly from a terminal. macOS only grants Local Network access
when LaunchServices starts the app; a terminal-spawned Electron can fail to
connect to the controller with `connect EHOSTUNREACH`. If prompted, allow
local network access for Electron.

## Packaging locally

```sh
npm run package:mac        # .dmg + .zip into dist/
npm run package:win        # .exe (NSIS) + .zip into dist/
npm run package:linux      # .AppImage + .deb into dist/
```

## CI

- **Build workflow** (`.github/workflows/build.yml`): runs on every push and pull request — install, run tests.
- **Release workflow** (`.github/workflows/release.yml`): triggered by a `v*` git tag. Builds unsigned installers for macOS, Windows, and Linux and attaches them to a GitHub Release for that tag.

## Publishing a release

Releases are versioned with git tags. To publish:

```sh
npm version patch   # or minor / major; bumps package.json and creates a git tag
git push --tags     # triggers the Release workflow
```

The workflow builds for all three platforms and creates a GitHub Release (with auto-generated notes) at `https://github.com/mikemucc/screenlogic-electron/releases`.

Installers are unsigned for now; macOS/Windows may show OS warnings on first launch.