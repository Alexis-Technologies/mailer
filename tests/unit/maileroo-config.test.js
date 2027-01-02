// Ported from upyo v0.7.0 (packages/maileroo/src/config.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createMailerooConfig } = require('../../src/maileroo/config.js');

describe('createMailerooConfig', () => {
  it('should apply default values to optional fields', () => {
    const config = {
      apiKey: 'test-key',
    };

    const resolved = createMailerooConfig(config);

    assert.equal(resolved.apiKey, 'test-key');
    assert.equal(resolved.baseUrl, 'https://smtp.maileroo.com/api/v2');
    assert.equal(resolved.timeout, 30000);
    assert.equal(resolved.retries, 3);
    assert.deepEqual(resolved.headers, {});
    assert.equal(resolved.tracking, undefined);
    assert.equal(resolved.tags, undefined);
  });

  it('should preserve provided optional values', () => {
    const config = {
      apiKey: 'test-key',
      baseUrl: 'https://maileroo.example.com/api',
      timeout: 60000,
      retries: 5,
      headers: { 'X-Custom': 'value' },
      tracking: false,
      tags: { campaign: 'welcome' },
    };

    const resolved = createMailerooConfig(config);

    assert.equal(resolved.apiKey, 'test-key');
    assert.equal(resolved.baseUrl, 'https://maileroo.example.com/api');
    assert.equal(resolved.timeout, 60000);
    assert.equal(resolved.retries, 5);
    assert.deepEqual(resolved.headers, { 'X-Custom': 'value' });
    assert.ok(!resolved.tracking);
    assert.deepEqual(resolved.tags, { campaign: 'welcome' });
  });

  it('should clone mutable header and tag defaults', () => {
    const headers = { 'X-Custom': 'value' };
    const tags = { campaign: 'welcome' };
    const resolved = createMailerooConfig({
      apiKey: 'test-key',
      headers,
      tags,
    });

    headers['X-Custom'] = 'changed';
    tags.campaign = 'changed';

    assert.deepEqual(resolved.headers, { 'X-Custom': 'value' });
    assert.deepEqual(resolved.tags, { campaign: 'welcome' });
  });

  it('should preserve zero timeout and retry values', () => {
    const resolved = createMailerooConfig({
      apiKey: 'test-key',
      timeout: 0,
      retries: 0,
    });

    assert.equal(resolved.timeout, 0);
    assert.equal(resolved.retries, 0);
  });

  it('should normalize trailing slashes from the base URL', () => {
    const resolved = createMailerooConfig({
      apiKey: 'test-key',
      baseUrl: 'https://maileroo.example.com/api///',
    });

    assert.equal(resolved.baseUrl, 'https://maileroo.example.com/api');
  });
});
