#!/usr/bin/env node
// Driver for the ScreenLogic Electron app (macOS).
//
// `launch` starts the app through LaunchServices (`open`), so macOS grants it
// Local Network access, with a Chrome DevTools Protocol port open. Every other
// command attaches to that port, acts on the page, and detaches: the app keeps
// running between invocations, so no REPL or tmux session is needed.
//
//   node .claude/skills/run-screenlogic-electron/driver.mjs launch state "ss home" quit
//
// Each argument is one command; quote commands that take arguments.
// Run `driver.mjs help` for the list.

import { chromium } from 'playwright-core';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const WORK_DIR = path.join(os.tmpdir(), 'screenlogic-driver');
const SESSION_FILE = path.join(WORK_DIR, 'session.json');
const SHOT_DIR = process.env.SCREENSHOT_DIR || path.join(WORK_DIR, 'shots');
const PORT = Number(process.env.SCREENLOGIC_CDP_PORT || 9222);
// Discovery alone takes 5 s; connecting and loading adds a few more.
const CONNECT_TIMEOUT_MS = 30000;
// Clicks inside these act on real pool equipment or change the controller's
// schedules (the schedule editor's Save and its delete confirmation).
const EQUIPMENT_CONTROLS = '.body-card, .header-standby-wrapper, .schedule-save, .schedule-delete-confirm';
// window.screenlogic functions that change equipment state or schedules.
const MUTATING_API = new Set([
  'setCircuitState',
  'cancelDelay',
  'setSetPoint',
  'setHeatMode',
  'sendLightCommand',
  'saveSchedule',
  'createSchedule',
  'deleteSchedule',
]);
const CONFIRM_HINT = 'This acts on the real pool equipment. Ask the user first, then repeat the command with --confirm.';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
fs.mkdirSync(SHOT_DIR, { recursive: true });

// ---------------------------------------------------------------- session

function readSession() {
  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// The app's main process: the one launched with our debugging port. Electron
// helper processes carry --type=..., the main process does not.
function findMainPid(port) {
  const ps = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  const line = ps.split('\n').find((l) => l.includes(`--remote-debugging-port=${port}`) && !l.includes('--type='));
  return line ? Number(line.trim().split(/\s+/)[0]) : null;
}

async function cdpResponds(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`);
    return res.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- page access

let browser = null;
let page = null;

async function attach() {
  if (page) return page;
  const session = readSession();
  if (!session || !isAlive(session.pid)) {
    throw new Error('app is not running - use `launch` first');
  }
  for (let i = 0; i < 60 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
    } catch {
      await sleep(250);
    }
  }
  if (!browser) throw new Error(`could not attach on port ${session.port}`);
  for (let i = 0; i < 60 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /^file:.*\/index\.html$/.test(p.url())) || null;
    if (!page) await sleep(250);
  }
  if (!page) throw new Error('app window not found');
  return page;
}

async function waitForOutcome() {
  const p = await attach();
  return p
    .waitForSelector('.bodies-grid, .status-view.error', { timeout: CONNECT_TIMEOUT_MS })
    .then(() => p.evaluate(() => (document.querySelector('.bodies-grid') ? 'connected' : 'error')))
    .catch(() => 'still loading');
}

// Reads the dashboard from the DOM: what a user would see.
function readState() {
  const q = (sel, root = document) => root.querySelector(sel);
  const text = (el) => (el ? el.textContent.trim() : null);
  const toggles = (root) =>
    Object.fromEntries(
      [...root.querySelectorAll('.circuit-toggle')].map((c) => [
        text(q('.circuit-name', c)),
        c.getAttribute('aria-checked') === 'true' ? 'on' : 'off',
      ])
    );

  if (q('.status-view.error')) return { view: 'error', message: text(q('.status-message')) };
  if (!q('.bodies-grid')) return { view: 'loading', message: text(q('.status-message')) };

  const pumpValues = [...document.querySelectorAll('.header-pump-value')].map(text);
  const lightsCard = [...document.querySelectorAll('.lights-features-row .body-card')].find((c) => !c.classList.contains('features-card'));
  const featuresCard = q('.features-card');
  return {
    view: 'dashboard',
    controller: text(q('.header-ip')),
    outside: text(q('.header-stat:last-child .header-stat-value')),
    pump: pumpValues.length ? { rpm: pumpValues[0], gpm: pumpValues[1] } : null,
    freezeProtect: !!q('.freeze-icon'),
    cleanerStandby: !!q('.header-standby-icon'),
    bodies: [...document.querySelectorAll('.bodies-grid .body-card')].map((card) => ({
      name: text(q('.body-name', card)),
      temp: text(q('.body-temp-inline', card)),
      power: text(q('.status-pill', card)),
      heating: !!q('.heater-running-indicator', card),
      heatMode: text(q('.heat-mode-btn.active', card)),
      setPoint: text(q('.temp-setpoint', card)),
      circuits: toggles(card),
    })),
    lights: lightsCard ? text(q('.status-pill', lightsCard)) : null,
    features: featuresCard ? toggles(featuresCard) : {},
  };
}

// ---------------------------------------------------------------- commands

function stripFlag(args, flag) {
  const has = args.includes(flag);
  return [args.filter((a) => a !== flag), has];
}

async function startApp(openArgs, label) {
  if (process.platform !== 'darwin') {
    throw new Error('this driver launches through macOS LaunchServices; it only runs on macOS');
  }
  const existing = readSession();
  if (existing && isAlive(existing.pid)) {
    console.log(`already running (pid ${existing.pid}, port ${existing.port}) - use \`quit\` first to relaunch`);
    return;
  }
  if (await cdpResponds(PORT)) {
    throw new Error(`port ${PORT} is in use by another process; set SCREENLOGIC_CDP_PORT`);
  }

  const log = path.join(WORK_DIR, 'app.log');
  const errLog = path.join(WORK_DIR, 'app.err.log');
  fs.rmSync(log, { force: true });
  fs.rmSync(errLog, { force: true });
  execFileSync('open', ['-n', '--stdout', log, '--stderr', errLog, ...openArgs(`--remote-debugging-port=${PORT}`)]);

  let pid = null;
  for (let i = 0; i < 80 && !pid; i++) {
    pid = findMainPid(PORT);
    if (!pid) await sleep(250);
  }
  if (!pid) throw new Error(`app did not start; see ${errLog}`);
  fs.writeFileSync(SESSION_FILE, JSON.stringify({ pid, port: PORT, label, log, errLog, startedAt: Date.now() }, null, 2));

  const outcome = await waitForOutcome();
  const state = await page.evaluate(readState);
  console.log(`launched ${label} (pid ${pid}) - ${outcome}${state.controller ? ` to ${state.controller}` : ''}${state.message ? `: ${state.message}` : ''}`);
}

const COMMANDS = {
  async launch(args) {
    const [, dev] = stripFlag(args, '--dev');
    // Same steps as `npm run start:mac` / `npm run dev:mac`.
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-renderer.js'), ...(dev ? ['--dev'] : [])], { stdio: 'ignore' });
    // Electron 45 downloads its binary on first use rather than on install.
    createRequire(path.join(ROOT, 'package.json'))('electron');
    const electronApp = path.join(ROOT, 'node_modules/electron/dist/Electron.app');
    const env = dev ? ['--env', 'NODE_ENV=development'] : [];
    await startApp((portArg) => [...env, electronApp, '--args', ROOT, portArg], dev ? 'source (dev)' : 'source');
  },

  async 'launch-packaged'(args) {
    const appPath = args[0] && path.resolve(args[0]);
    if (!appPath || !appPath.endsWith('.app') || !fs.existsSync(appPath)) {
      throw new Error('usage: launch-packaged <path/to/ScreenLogic.app>');
    }
    await startApp((portArg) => [appPath, '--args', portArg], `packaged ${path.basename(appPath)}`);
  },

  async status() {
    const session = readSession();
    if (!session || !isAlive(session.pid)) return console.log('not running');
    const state = await (await attach()).evaluate(readState);
    console.log(`running ${session.label} (pid ${session.pid}, port ${session.port}) - view: ${state.view}`);
  },

  async state() {
    console.log(JSON.stringify(await (await attach()).evaluate(readState), null, 2));
  },

  async ss(args) {
    const name = args[0] || `ss-${Date.now()}`;
    const file = path.join(SHOT_DIR, `${name}.png`);
    await (await attach()).screenshot({ path: file });
    console.log('screenshot:', file);
  },

  async text(args) {
    const sel = args.join(' ') || 'body';
    console.log(await (await attach()).evaluate((s) => document.querySelector(s)?.innerText ?? '(no match)', sel));
  },

  async wait(args) {
    const [sel, ms] = args;
    try {
      await (await attach()).waitForSelector(sel, { timeout: Number(ms) || 10000 });
      console.log('found:', sel);
    } catch {
      console.log('TIMEOUT:', sel);
    }
  },

  // Clicks through the DOM. Controls on the cards act on real equipment.
  async click(rawArgs) {
    const [args, confirmed] = stripFlag(rawArgs, '--confirm');
    const sel = args.join(' ');
    const result = await (await attach()).evaluate(
      ([s, controls, ok]) => {
        const el = document.querySelector(s);
        if (!el) return 'NOT_FOUND';
        if (el.closest(controls) && !ok) return 'NEEDS_CONFIRM';
        el.click();
        return 'OK';
      },
      [sel, EQUIPMENT_CONTROLS, confirmed]
    );
    console.log('click', sel, '->', result === 'NEEDS_CONFIRM' ? `refused. ${CONFIRM_HINT}` : result);
  },

  async 'click-text'(rawArgs) {
    const [args, confirmed] = stripFlag(rawArgs, '--confirm');
    const wanted = args.join(' ');
    const result = await (await attach()).evaluate(
      ([t, controls, ok]) => {
        const candidates = [...document.querySelectorAll('button, [role="switch"]')];
        const el = candidates.find((e) => e.textContent.trim() === t) || candidates.find((e) => e.textContent.includes(t));
        if (!el) return 'NOT_FOUND';
        if (el.closest(controls) && !ok) return 'NEEDS_CONFIRM';
        el.click();
        return `OK: ${el.tagName.toLowerCase()}.${el.className}`;
      },
      [wanted, EQUIPMENT_CONTROLS, confirmed]
    );
    console.log('click-text', JSON.stringify(wanted), '->', result === 'NEEDS_CONFIRM' ? `refused. ${CONFIRM_HINT}` : result);
  },

  // Evaluates in the page. The page has no Node access; window.screenlogic is
  // the only way to the controller.
  async eval(args) {
    const value = await (await attach()).evaluate(args.join(' '));
    console.log(JSON.stringify(value, null, 2));
  },

  // Calls window.screenlogic.<fn>(...args); each arg is parsed as JSON.
  async api(rawArgs) {
    const [args, confirmed] = stripFlag(rawArgs, '--confirm');
    const [fn, ...fnArgs] = args;
    if (!fn) throw new Error('usage: api <function> [json args...]');
    if (MUTATING_API.has(fn) && !confirmed) {
      console.log(`api ${fn} refused. ${CONFIRM_HINT}`);
      return;
    }
    const parsed = fnArgs.map((a) => JSON.parse(a));
    const value = await (await attach()).evaluate(
      ([name, callArgs]) => {
        if (typeof window.screenlogic[name] !== 'function') {
          return { error: `not exposed: ${name}`, available: Object.keys(window.screenlogic) };
        }
        return window.screenlogic[name](...callArgs);
      },
      [fn, parsed]
    );
    console.log(JSON.stringify(value, null, 2));
  },

  // The main process log. In `launch --dev` it also has every renderer console
  // line, including node-screenlogic's protocol trace.
  async logs(args) {
    const session = readSession();
    if (!session) return console.log('no session');
    const n = Number(args[0]) || 40;
    for (const file of [session.log, session.errLog]) {
      const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
      console.log(`--- ${file} (${lines.length} lines, last ${Math.min(n, lines.length)})`);
      for (const line of lines.slice(-n)) console.log(line.replace(/%c|color: #[0-9A-F]+|color: inherit/gi, '').replace(/\s+/g, ' '));
    }
  },

  async windows() {
    await attach();
    for (const p of browser.contexts().flatMap((c) => c.pages())) console.log(' ', p.url());
  },

  // Closes the window the way a user does. The app first unregisters from the
  // controller (bounded at 2 s), then exits.
  async quit() {
    const session = readSession();
    if (!session || !isAlive(session.pid)) {
      fs.rmSync(SESSION_FILE, { force: true });
      return console.log('not running');
    }
    const started = Date.now();
    await (await attach()).evaluate(() => window.close()).catch(() => {});
    while (isAlive(session.pid) && Date.now() - started < 5000) await sleep(50);
    if (isAlive(session.pid)) {
      process.kill(session.pid, 'SIGKILL');
      console.log('quit: app did not exit within 5 s - killed it');
    } else {
      console.log(`quit: app exited ${Date.now() - started} ms after the window closed`);
    }
    fs.rmSync(SESSION_FILE, { force: true });
    page = null;
  },

  help() {
    console.log(`commands (one per argument; quote commands with arguments):
  launch [--dev]                 build the renderer, start the app from source, wait for it to connect
  launch-packaged <app>          start a packaged build, e.g. dist/mac-arm64/ScreenLogic.app
  status                         is the app running, which view is showing
  state                          dashboard as JSON: temps, power, heat modes, circuits
  ss [name]                      screenshot -> ${SHOT_DIR}/<name>.png
  text [css]                     innerText of an element (default: body)
  wait <css> [ms]                wait for an element
  click <css> [--confirm]        DOM click; equipment controls need --confirm
  click-text <text> [--confirm]  click a button/switch by its text
  eval <js>                      evaluate in the page, print JSON (promises are awaited)
  api <fn> [json...] [--confirm] call window.screenlogic.<fn>; writes need --confirm
  logs [n]                       tail the app's stdout/stderr logs
  windows                        list the app's pages
  quit                           close the window and wait for the app to exit`);
  },
};

// ---------------------------------------------------------------- main

const commandLines = process.argv.slice(2);
if (commandLines.length === 0) commandLines.push('help');

let failed = false;
for (const line of commandLines) {
  const [cmd, ...args] = line.trim().split(/\s+/);
  const fn = COMMANDS[cmd];
  if (!fn) {
    console.log(`unknown command: ${cmd} - try: help`);
    failed = true;
    break;
  }
  try {
    await fn(args);
  } catch (err) {
    console.log(`ERROR (${cmd}): ${err.message.split('\n')[0]}`);
    failed = true;
    break;
  }
}
// Drop the CDP connection without closing the app; browser.close() could end it.
process.exit(failed ? 1 : 0);
