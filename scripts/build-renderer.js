'use strict';

// Bundles renderer.js (React and all) into out/renderer.js, which index.html
// loads. The page runs without Node integration, so it cannot require()
// anything at runtime, and React 19 ships no browser build to load directly.
//
//   node scripts/build-renderer.js         production build (minified)
//   node scripts/build-renderer.js --dev   development build (React dev mode, source map)

const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');

function buildRenderer({ dev = false, write = true } = {}) {
  return esbuild.buildSync({
    entryPoints: [path.join(root, 'renderer.js')],
    outfile: path.join(root, 'out', 'renderer.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: !dev,
    // Inline, so a production build never leaves a stale map file in out/.
    sourcemap: dev ? 'inline' : false,
    define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
    write,
    logLevel: write ? 'info' : 'silent',
  });
}

if (require.main === module) {
  buildRenderer({ dev: process.argv.includes('--dev') });
}

module.exports = { buildRenderer };
