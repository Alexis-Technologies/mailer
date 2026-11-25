const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const pkg = require('../../package.json');
const version = require('../../src/version.js');

describe('Version', () => {
  it('should have src/version.js match package.json', () => {
    assert.deepStrictEqual(version, { name: pkg.name, version: pkg.version });
  });
});
