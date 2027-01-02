// Ported from upyo v0.7.0 (packages/lettermint/src/config.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createLettermintConfig } = require('../../src/lettermint/config.js');

describe('createLettermintConfig', () => {
  it('should apply default values to optional fields', () => {
    const config = {
      apiToken: 'test-token',
    };

    const resolved = createLettermintConfig(config);

    assert.equal(resolved.apiToken, 'test-token');
    assert.equal(resolved.baseUrl, 'https://api.lettermint.co');
    assert.equal(resolved.timeout, 30000);
    assert.equal(resolved.retries, 3);
    assert.deepEqual(resolved.headers, {});
    assert.equal(resolved.route, undefined);
    assert.equal(resolved.tag, undefined);
    assert.equal(resolved.metadata, undefined);
    assert.equal(resolved.settings, undefined);
  });

  it('should preserve provided optional values', () => {
    const config = {
      apiToken: 'test-token',
      baseUrl: 'https://lettermint.example.com',
      timeout: 60000,
      retries: 5,
      headers: { 'X-Custom': 'value' },
      route: 'transactional',
      tag: 'welcome',
      metadata: { campaign_id: 'welcome-2026' },
      settings: {
        trackOpens: false,
        trackClicks: true,
      },
    };

    const resolved = createLettermintConfig(config);

    assert.equal(resolved.apiToken, 'test-token');
    assert.equal(resolved.baseUrl, 'https://lettermint.example.com');
    assert.equal(resolved.timeout, 60000);
    assert.equal(resolved.retries, 5);
    assert.deepEqual(resolved.headers, { 'X-Custom': 'value' });
    assert.equal(resolved.route, 'transactional');
    assert.equal(resolved.tag, 'welcome');
    assert.deepEqual(resolved.metadata, { campaign_id: 'welcome-2026' });
    assert.deepEqual(resolved.settings, {
      trackOpens: false,
      trackClicks: true,
    });
  });

  it('should preserve zero timeout and retry values', () => {
    const resolved = createLettermintConfig({
      apiToken: 'test-token',
      timeout: 0,
      retries: 0,
    });

    assert.equal(resolved.timeout, 0);
    assert.equal(resolved.retries, 0);
  });

  it('should normalize trailing slashes from the base URL', () => {
    const resolved = createLettermintConfig({
      apiToken: 'test-token',
      baseUrl: 'https://lettermint.example.com///',
    });

    assert.equal(resolved.baseUrl, 'https://lettermint.example.com');
  });
});
