// Ported from upyo v0.7.0 (packages/ses/src/config.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createSesConfig } = require('../../src/ses/config.js');

describe('createSesConfig', () => {
  it('should apply default values', () => {
    const config = {
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
    };

    const resolved = createSesConfig(config);

    assert.equal(resolved.region, 'us-east-1');
    assert.equal(resolved.timeout, 30000);
    assert.equal(resolved.retries, 3);
    assert.equal(resolved.validateSsl, true);
    assert.deepEqual(resolved.headers, {});
    assert.deepEqual(resolved.defaultTags, {});
    assert.equal(resolved.configurationSetName, undefined);
  });

  it('should preserve provided values', () => {
    const config = {
      authentication: {
        type: 'session',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
        sessionToken: 'test-token',
      },
      region: 'eu-west-1',
      timeout: 15000,
      retries: 5,
      headers: { 'X-Custom': 'value' },
      configurationSetName: 'test-config-set',
      defaultTags: { environment: 'test' },
    };

    const resolved = createSesConfig(config);

    assert.deepEqual(resolved.authentication, config.authentication);
    assert.equal(resolved.region, 'eu-west-1');
    assert.equal(resolved.timeout, 15000);
    assert.equal(resolved.retries, 5);
    // Changed after the port: fetch cannot skip the check of a certificate, so
    // `validateSsl: false` is refused rather than accepted and ignored.
    assert.equal(resolved.validateSsl, true);
    assert.throws(() => createSesConfig({ ...config, validateSsl: false }), TypeError);
    assert.deepEqual(resolved.headers, { 'X-Custom': 'value' });
    assert.equal(resolved.configurationSetName, 'test-config-set');
    assert.deepEqual(resolved.defaultTags, { environment: 'test' });
  });

  it('should handle credentials authentication', () => {
    const config = {
      authentication: {
        type: 'credentials',
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      },
    };

    const resolved = createSesConfig(config);

    assert.equal(resolved.authentication.type, 'credentials');
    if (resolved.authentication.type === 'credentials') {
      assert.equal(resolved.authentication.accessKeyId, 'AKIAIOSFODNN7EXAMPLE');
      assert.equal(
        resolved.authentication.secretAccessKey,
        'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      );
    }
  });

  it('should handle session authentication', () => {
    const config = {
      authentication: {
        type: 'session',
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        sessionToken: 'example-session-token',
      },
    };

    const resolved = createSesConfig(config);

    assert.equal(resolved.authentication.type, 'session');
    if (resolved.authentication.type === 'session') {
      assert.equal(resolved.authentication.accessKeyId, 'AKIAIOSFODNN7EXAMPLE');
      assert.equal(
        resolved.authentication.secretAccessKey,
        'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      );
      assert.equal(resolved.authentication.sessionToken, 'example-session-token');
    }
  });
});
