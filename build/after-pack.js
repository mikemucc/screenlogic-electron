'use strict';

// electron-builder afterPack hook: flip Electron fuses, then ad-hoc sign the
// macOS app.
//
// Fuses: turn off the ways to run the packaged binary as a plain Node.js
// process (ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect). Otherwise any
// program could borrow the app, and the Local Network permission macOS gave
// it, to run its own code. Fuses are flipped here rather than through
// electron-builder's `electronFuses` option because that option runs after
// this hook: it would rewrite the binary after the signing below and break
// the signature.
//
// Signing: this project publishes unsigned releases (no Developer ID), so
// electron-builder either skips signing entirely (leaving a "code object is
// not signed at all" bundle) or leaves a broken linker-signed signature
// ("code has no resources but signature indicates they must be present").
// macOS reports either condition as "damaged or invalid" when the bundle is
// quarantined from a download. A clean ad-hoc signature makes
// `codesign --verify --deep --strict` pass and lets the user bypass Gatekeeper
// with `xattr -dr com.apple.quarantine`.
//
// This hook fires for every target on every platform before DMG/zip creation.
// Only macOS produces an .app bundle, so signing detects it by scanning the
// output directory and does nothing on win/linux.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { FuseVersion, FuseV1Options } = require('@electron/fuses');

const FUSES = {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
};

function adHocSignMacApps(appOutDir) {
  const apps = fs
    .readdirSync(appOutDir)
    .filter((entry) => entry.endsWith('.app'))
    .map((entry) => path.join(appOutDir, entry));

  for (const appPath of apps) {
    // --force --deep --sign - writes a valid ad-hoc signature for the whole
    // bundle, inside-out, overwriting whatever electron-builder produced.
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
      stdio: 'inherit',
    });

    // Fail the build loudly if the signature did not become valid, rather than
    // shipping another "damaged" installer.
    execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], {
      stdio: 'inherit',
    });
  }
}

module.exports = async function afterPack(context) {
  const appOutDir = context.appOutDir;
  if (!appOutDir) {
    return;
  }

  await context.packager.addElectronFuses(context, FUSES);
  adHocSignMacApps(appOutDir);
};

module.exports.FUSES = FUSES;
