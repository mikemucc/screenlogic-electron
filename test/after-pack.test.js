'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const { FuseV1Options } = require('@electron/fuses');

describe('afterPack hook', () => {
  let afterPack;
  let outDir;
  let calls;

  beforeEach(() => {
    jest.resetModules();
    calls = [];
    jest.spyOn(childProcess, 'execFileSync').mockImplementation((cmd, args) => {
      calls.push(`${cmd} ${args[0]}`);
    });
    afterPack = require('../build/after-pack');
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'after-pack-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  function context() {
    return {
      appOutDir: outDir,
      packager: {
        addElectronFuses: jest.fn(async () => {
          calls.push('fuses');
        }),
      },
    };
  }

  test('turns off running the app as plain Node', () => {
    expect(afterPack.FUSES[FuseV1Options.RunAsNode]).toBe(false);
    expect(afterPack.FUSES[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(false);
    expect(afterPack.FUSES[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false);
  });

  test('flips fuses before signing the macOS app', async () => {
    fs.mkdirSync(path.join(outDir, 'ScreenLogic.app'));
    const ctx = context();
    await afterPack(ctx);

    expect(ctx.packager.addElectronFuses).toHaveBeenCalledWith(ctx, afterPack.FUSES);
    expect(calls).toEqual(['fuses', 'codesign --force', 'codesign --verify']);
  });

  test('flips fuses but signs nothing on other platforms', async () => {
    fs.writeFileSync(path.join(outDir, 'ScreenLogic.exe'), '');
    await afterPack(context());
    expect(calls).toEqual(['fuses']);
  });
});
