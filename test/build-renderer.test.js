'use strict';

const { buildRenderer } = require('../scripts/build-renderer');

describe('renderer bundle', () => {
  let output;

  beforeAll(() => {
    const result = buildRenderer({ write: false });
    expect(result.errors).toEqual([]);
    output = result.outputFiles[0].text;
  });

  test('bundles React for production', () => {
    expect(output.length).toBeGreaterThan(10000);
    expect(output).not.toContain('process.env.NODE_ENV');
  });

  test('loads nothing at runtime: the page has no require()', () => {
    expect(output).not.toMatch(/\brequire\(["']/);
  });

  test('does not bundle the controller library, which stays in preload.js', () => {
    expect(output).not.toContain('node-screenlogic');
  });
});
