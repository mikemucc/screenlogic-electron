# Copilot Instructions for screenlogic-electron

## Build, Test, and Run

```bash
npm start              # Build the renderer bundle and run the app
npm run start:mac      # Same, launched through LaunchServices (needed for Local Network access on macOS)
npm run dev            # Development build with DevTools open
npm test               # Run Jest tests (--runInBand: single-threaded)
npm test -- pattern    # Run tests matching pattern
npm run package        # Build the app with electron-builder
```

## Architecture

- **main.js**: Electron main process. Opens the window with `contextIsolation: true` and `nodeIntegration: false`, blocks navigation and new windows, denies permission requests, and asks the renderer to disconnect from the controller before the window closes (`screenlogic:shutdown` → `screenlogic:shutdown-complete`, with a timeout). It does not talk to the controller itself.
- **preload.js**: Runs in the renderer process with Node access (`sandbox: false`). Loads `src/screenlogic-service.js` and exposes only the functions `renderer.js` uses as `window.screenlogic` via `contextBridge.exposeInMainWorld`. Discovery and the controller connection live here because that is the path that finds local controllers on macOS.
- **src/screenlogic-service.js**: Wraps `node-screenlogic`. Tracks the current finder, remote login, and client registration; `shutdown()` unregisters and closes. Keeps its own set of equipment state subscribers and re-attaches to the unit on every connect, because `node-screenlogic`'s `closeAsync()` removes all listeners.
- **renderer.js**: React UI, bundled with esbuild into `out/renderer.js` (`scripts/build-renderer.js`), which `index.html` loads. The page cannot `require()` anything.
- **src/renderer-state.js**: Pure helpers the renderer uses to turn controller data into UI state; unit tested in Node.

## Key Conventions

**Equipment state flows through one subscription.** `node-screenlogic` emits `equipmentState` for push updates and for replies to `getEquipmentState()`. The renderer applies controller state only in its `onEquipmentStateUpdate` handler; other code that wants fresh state just calls `getEquipmentState()`.

**Least privilege in the preload.** Expose a service function to the page only when `renderer.js` needs it, through a wrapper that names its arguments.

**Packaging.** `build/after-pack.js` flips Electron fuses (no `RunAsNode`, `NODE_OPTIONS`, or `--inspect`) and then ad-hoc signs the macOS app. Fuses must be flipped before signing, which is why this is done in `afterPack` and not with electron-builder's `electronFuses` option.

## Common Tasks

**Using another controller function in the UI:**
1. Add or reuse the wrapper in `src/screenlogic-service.js` and test it in `test/screenlogic-service.test.js`.
2. Expose it in `preload.js` and add it to `EXPECTED_API` in `test/preload.test.js`.
3. Call it from `renderer.js` as `window.screenlogic.<name>(...)`.
