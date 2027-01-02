// Ported from upyo v0.7.0 (packages/mailtrap/src/config.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createMailtrapConfig } = require('../../src/mailtrap/config.js');

describe('createMailtrapConfig', () => {
  it('should apply default values to optional fields', () => {
    const config = {
      apiToken: 'test-token',
    };

    const resolved = createMailtrapConfig(config);

    assert.equal(resolved.apiToken, 'test-token');
    assert.ok(!resolved.sandbox);
    assert.equal(resolved.inboxId, undefined);
    assert.equal(resolved.sendBaseUrl, 'https://send.api.mailtrap.io');
    assert.equal(resolved.sandboxBaseUrl, 'https://sandbox.api.mailtrap.io');
    assert.equal(resolved.defaultCategory, 'transactional');
    assert.equal(resolved.userAgent, '@alexify/mailer/mailtrap');
    assert.equal(resolved.timeout, 30000);
    assert.equal(resolved.retries, 3);
    assert.ok(resolved.validateSsl);
    assert.deepEqual(resolved.headers, {});
    assert.equal(resolved.metadata, undefined);
  });

  it('should preserve provided optional values', () => {
    const config = {
      apiToken: 'test-token',
      sandbox: true,
      inboxId: 12345,
      sendBaseUrl: 'https://send.example.com',
      sandboxBaseUrl: 'https://sandbox.example.com',
      defaultCategory: 'integration-test',
      metadata: { campaign_id: 'welcome-2026' },
      userAgent: 'test-agent',
      timeout: 60000,
      retries: 5,
      headers: { 'X-Custom': 'value' },
    };

    const resolved = createMailtrapConfig(config);

    assert.equal(resolved.apiToken, 'test-token');
    assert.ok(resolved.sandbox);
    assert.equal(resolved.inboxId, 12345);
    assert.equal(resolved.sendBaseUrl, 'https://send.example.com');
    assert.equal(resolved.sandboxBaseUrl, 'https://sandbox.example.com');
    assert.equal(resolved.defaultCategory, 'integration-test');
    assert.deepEqual(resolved.metadata, { campaign_id: 'welcome-2026' });
    assert.equal(resolved.userAgent, 'test-agent');
    assert.equal(resolved.timeout, 60000);
    assert.equal(resolved.retries, 5);
    assert.deepEqual(resolved.headers, { 'X-Custom': 'value' });
  });

  it('should copy custom headers', () => {
    const headers = { 'X-Custom': 'value' };
    const resolved = createMailtrapConfig({
      apiToken: 'test-token',
      headers,
    });

    headers['X-Custom'] = 'changed';

    assert.deepEqual(resolved.headers, { 'X-Custom': 'value' });
  });

  it('should preserve zero timeout and retry values', () => {
    const resolved = createMailtrapConfig({
      apiToken: 'test-token',
      timeout: 0,
      retries: 0,
    });

    assert.equal(resolved.timeout, 0);
    assert.equal(resolved.retries, 0);
  });

  it('should normalize trailing slashes from base URLs', () => {
    const resolved = createMailtrapConfig({
      apiToken: 'test-token',
      sendBaseUrl: 'https://send.example.com///',
      sandboxBaseUrl: 'https://sandbox.example.com///',
    });

    assert.equal(resolved.sendBaseUrl, 'https://send.example.com');
    assert.equal(resolved.sandboxBaseUrl, 'https://sandbox.example.com');
  });

  it('should require inboxId when sandbox mode is enabled', () => {
    assert.throws(
      () =>
        createMailtrapConfig({
          apiToken: 'test-token',
          sandbox: true,
        }),
      {
        // Changed after the port: a MailerRangeError with its code.
        name: 'MailerRangeError',
        code: 'ALX_ERR_INVALID_CONFIG',
        message: '`inboxId` is required when Mailtrap sandbox mode is enabled.',
      },
    );
  });

  it('should reject non-finite numeric inbox IDs', () => {
    for (const inboxId of [Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () =>
          createMailtrapConfig({
            apiToken: 'test-token',
            sandbox: true,
            inboxId,
          }),
        {
          name: 'MailerRangeError',
          code: 'ALX_ERR_INVALID_CONFIG',
          message: '`inboxId` is required when Mailtrap sandbox mode is enabled.',
        },
      );
    }
  });
});
