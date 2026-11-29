// Ported from upyo v0.7.0 (packages/smtp/src/smtp-transport.oauth2.e2e.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { SmtpTransport } = require('../../src/smtp/smtp-transport.js');
const {
  createTestMessage,
  getOAuth2TestConfig,
  isOAuth2TestingEnabled,
} = require('../helpers/smtp/test-config.js');

// These tests run against a real OAuth 2.0-enabled SMTP server (e.g. Gmail or
// Outlook).  They are skipped unless the SMTP_OAUTH2_* environment variables
// are configured.  See packages/smtp/README.md for the required variables and
// how to mint a token with google-auth-library / msal-node.
describe(
  'SmtpTransport OAuth 2.0 E2E',
  { skip: !isOAuth2TestingEnabled() && 'the variables of the OAuth 2.0 SMTP account are not set' },
  () => {
    if (!isOAuth2TestingEnabled()) return;

    it('should send a real message authenticated via OAuth 2.0', async () => {
      const { smtp, from, to } = getOAuth2TestConfig();
      const transport = new SmtpTransport(smtp);
      try {
        const receipt = await transport.send(
          createTestMessage({ senderEmail: from, recipientEmail: to }),
        );
        assert.ok(
          receipt.successful,
          receipt.successful ? undefined : receipt.errorMessages.join('; '),
        );
      } finally {
        await transport.closeAllConnections();
      }
    });

    it('should reuse a cached token across multiple sends', async (t) => {
      const { smtp, from, to, usesRefreshFlow } = getOAuth2TestConfig();
      if (!usesRefreshFlow) {
        t.skip('requires refresh-token auth to exercise token caching');
        return;
      }
      const transport = new SmtpTransport(smtp);
      try {
        const first = await transport.send(
          createTestMessage({ senderEmail: from, recipientEmail: to }),
        );
        const second = await transport.send(
          createTestMessage({ senderEmail: from, recipientEmail: to }),
        );
        assert.ok(first.successful);
        assert.ok(second.successful);
      } finally {
        await transport.closeAllConnections();
      }
    });
  },
);
