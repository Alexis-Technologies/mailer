// Not ported: tests of the Scaleway, Lettermint, Maileroo, SMTP2GO and Azure
// verifiers of ./webhooks, against requests made as each provider documents.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const {
  createMemoryReplayStore,
  WebhookVerificationError,
} = require('../../src/webhooks/index.js');
const { createScalewayWebhookVerifier } = require('../../src/webhooks/scaleway/index.js');
const { createAzureWebhookVerifier } = require('../../src/webhooks/azure/index.js');
const { createSmtp2goWebhookVerifier } = require('../../src/webhooks/smtp2go/index.js');
const { createLettermintWebhookVerifier } = require('../../src/webhooks/lettermint/index.js');
const { createMailerooWebhookVerifier } = require('../../src/webhooks/maileroo/index.js');
const { certificate, certificateFetch, scaleway, signSns } = require('../helpers/webhooks/sns.js');

const rejects = async (promise, reason) => {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof WebhookVerificationError, String(error));
    assert.strictEqual(error.reason, reason, error.message);
    return true;
  });
};
const plain = (event) => ({ ...event, metadata: { ...event.metadata } });
const basic = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

const SCW_TOPIC = 'arn:scw:sns:fr-par:project-1:tem-events';
const SCW_CERT = 'https://messaging.s3.fr-par.scw.cloud/fr-par/sns/cert-1.pem';
const scwMessage = (record, fields = {}) =>
  signSns(
    {
      Type: 'Notification',
      MessageId: fields.MessageId ?? 'scw-1',
      TopicArn: SCW_TOPIC,
      Message: typeof record === 'string' ? record : JSON.stringify(record),
      Timestamp: '2027-01-01T12:00:00.000Z',
      SigningCertURL: SCW_CERT,
      ...fields,
    },
    '2',
    scaleway.privateKey,
  );

describe('Webhooks Scaleway', () => {
  it('should verify an SNS message signed by a certificate the trust chain issued', async () => {
    const served = certificateFetch(scaleway.certificate);
    const verifier = createScalewayWebhookVerifier({
      topicArns: [SCW_TOPIC],
      trustChain: scaleway.trustChain,
      fetch: served.fetch,
      now: () => Date.parse('2027-01-01T12:00:30Z'),
      replayStore: createMemoryReplayStore(),
    });
    const record = {
      id: 'ev-1',
      type: 'email_dropped',
      created_at: '2027-01-01T11:59:00Z',
      email_id: 'em-1',
      email_to: 'bob@example.com',
      email_headers: [
        { key: 'X-Metadata-orderId', value: '42' },
        { key: 'Subject', value: 'Hi' },
      ],
      email_response_code: 550,
      email_response_message: 'No such mailbox',
    };
    const { events } = await verifier.verify({ body: JSON.stringify(scwMessage(record)) });
    assert.deepStrictEqual(plain(events[0]), {
      provider: 'scaleway',
      channel: 'email',
      type: 'bounced',
      id: 'ev-1',
      messageId: 'em-1',
      recipient: 'bob@example.com',
      occurredAt: new Date('2027-01-01T11:59:00Z'),
      bounce: { kind: 'hard', code: '550', diagnostic: 'No such mailbox' },
      tags: [],
      metadata: { orderId: '42' },
      raw: record,
    });
    for (const [type, expected] of [
      ['email_queued', 'accepted'],
      ['email_delivered', 'delivered'],
      ['email_deferred', 'deferred'],
      ['email_mailbox_not_found', 'bounced'],
      ['email_blocklisted', 'rejected'],
      ['email_spam', 'complained'],
      ['blocklist_created', 'unknown'],
    ]) {
      const message = scwMessage({ type, blocklist_type: 'mailbox_full' }, { MessageId: type });
      const result = await verifier.verify({ body: JSON.stringify(message) });
      assert.strictEqual(result.events[0].type, expected, type);
      assert.strictEqual(result.events[0].id, type);
    }
    const text = await verifier.verify({
      body: JSON.stringify(scwMessage('text', { MessageId: 'text' })),
    });
    assert.strictEqual(text.events[0].type, 'unknown');
    const subscription = signSns(
      {
        Type: 'SubscriptionConfirmation',
        MessageId: 'sub-1',
        Token: 't',
        TopicArn: SCW_TOPIC,
        Message: 'Confirm',
        SubscribeURL: 'https://sns.mnq.fr-par.scaleway.com/confirm?token=t',
        Timestamp: '2027-01-01T12:00:00.000Z',
        SigningCertURL: SCW_CERT,
      },
      '2',
      scaleway.privateKey,
    );
    const confirmed = await verifier.verify({ body: JSON.stringify(subscription) });
    assert.strictEqual(confirmed.confirmation.subscribeUrl, subscription.SubscribeURL);
    assert.strictEqual(served.requests.length, 1);
  });

  it('should require a pinned certificate to be a CA, valid when it is trusted', async () => {
    // Before: any certificate of the trust chain issued, a CA or not, valid or
    // not, so a pinned leaf let what it signed through from any Scaleway host.
    const fixtures = require('node:path').join(__dirname, '..', 'fixtures', 'webhooks');
    const read = (name) => require('node:fs').readFileSync(`${fixtures}/${name}`, 'utf8');
    assert.throws(
      () =>
        createScalewayWebhookVerifier({
          topicArns: [SCW_TOPIC],
          trustChain: scaleway.certificate,
          replayStore: null,
        }),
      /no CA/,
    );
    // A CA valid in 2020, which issued a leaf valid until 2120.
    const expired = (now) =>
      createScalewayWebhookVerifier({
        topicArns: [SCW_TOPIC],
        trustChain: read('scaleway-expired-ca.pem'),
        fetch: certificateFetch(read('scaleway-cert-of-expired-ca.pem')).fetch,
        now: () => Date.parse(now),
        replayStore: null,
      });
    const at = (timestamp) =>
      JSON.stringify(scwMessage({ type: 'email_spam' }, { Timestamp: timestamp }));
    await rejects(
      expired('2027-01-01T12:00:30Z').verify({ body: at('2027-01-01T12:00:00.000Z') }),
      'certificate',
    );
    const { events } = await expired('2020-06-01T12:00:30Z').verify({
      body: at('2020-06-01T12:00:00.000Z'),
    });
    assert.strictEqual(events[0].type, 'complained');
  });

  it('should refuse a certificate the trust chain did not issue, or off Scaleway', async () => {
    // The SES test certificate is self-signed, not issued by the test CA.
    const foreign = createScalewayWebhookVerifier({
      topicArns: [SCW_TOPIC],
      trustChain: scaleway.trustChain,
      fetch: certificateFetch(certificate).fetch,
      now: () => Date.parse('2027-01-01T12:00:30Z'),
      replayStore: null,
    });
    await rejects(
      foreign.verify({ body: JSON.stringify(scwMessage({ type: 'email_spam' })) }),
      'certificate',
    );
    const offHost = scwMessage(
      { type: 'email_spam' },
      { SigningCertURL: 'https://sns.eu-west-1.amazonaws.com/c.pem' },
    );
    await rejects(foreign.verify({ body: JSON.stringify(offHost) }), 'certificate');
    assert.throws(() => createScalewayWebhookVerifier({ topicArns: [SCW_TOPIC] }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /trustChain is the PEM/,
    });
    assert.throws(
      () => createScalewayWebhookVerifier({ topicArns: [SCW_TOPIC], trustChain: 'no certificate' }),
      { code: 'ALX_ERR_INVALID_CONFIG', message: /holds no certificate/ },
    );
    assert.throws(
      () => createScalewayWebhookVerifier({ trustChain: scaleway.trustChain }),
      /topicArns/,
    );
  });
});

describe('Webhooks Lettermint', () => {
  it('should verify the HMAC of the time and body, within a window, once', async () => {
    const secret = 'whsec_lettermint';
    const verifier = createLettermintWebhookVerifier({
      secret,
      now: () => 1_800_000_000_000,
      replayStore: createMemoryReplayStore(),
    });
    const sign = (body, t = '1800000000') => ({
      body,
      headers: {
        'X-Lettermint-Signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`,
      },
    });
    const payload = {
      id: 'del-1',
      event: 'message.hard_bounced',
      timestamp: '2027-01-15T08:00:00Z',
      data: {
        message_id: 'lm-1',
        recipient: 'bob@example.com',
        response: { status_code: 550, enhanced_status_code: '5.1.1', content: 'unknown user' },
        metadata: { orderId: '42' },
        tag: 'welcome',
        tags: [],
      },
    };
    const body = JSON.stringify(payload);
    const taken = await verifier.verify(sign(body));
    const { events } = taken;
    assert.deepStrictEqual(plain(events[0]), {
      provider: 'lettermint',
      channel: 'email',
      type: 'bounced',
      id: 'del-1',
      messageId: 'lm-1',
      recipient: 'bob@example.com',
      occurredAt: new Date('2027-01-15T08:00:00Z'),
      bounce: { kind: 'hard', code: '5.1.1', diagnostic: 'unknown user' },
      tags: ['welcome'],
      metadata: { orderId: '42' },
      raw: payload,
    });
    await taken.commit();
    await rejects(verifier.verify(sign(body)), 'replay');
    await rejects(verifier.verify({ body, headers: {} }), 'signature');
    await rejects(
      verifier.verify({ ...sign(body), body: body.replace('bob', 'eve') }),
      'signature',
    );
    await rejects(
      verifier.verify(sign(JSON.stringify({ ...payload, id: 'old' }), '1799990000')),
      'timestamp',
    );
    const cases = [
      ['message.created', 'accepted'],
      ['message.delivered', 'delivered'],
      ['message.soft_bounced', 'bounced'],
      ['message.spam_complaint', 'complained'],
      ['message.failed', 'rejected'],
      ['message.suppressed', 'rejected'],
      ['message.unsubscribed', 'unsubscribed'],
      ['message.opened', 'opened'],
      ['message.clicked', 'clicked'],
      ['webhook.test', 'unknown'],
    ];
    for (const [event, type] of cases) {
      const each = JSON.stringify({
        id: event,
        event,
        data: {
          tags: ['a', 'b'],
          destination_url: 'https://e.com',
          reason_code: 'enforced_tls_failed',
          response: { status_code: 421 },
        },
      });
      const result = await verifier.verify(sign(each));
      assert.strictEqual(result.events[0].type, type, event);
    }
    const soft = await verifier.verify(
      sign(JSON.stringify({ id: 'soft', event: 'message.soft_bounced', data: {} })),
    );
    assert.deepStrictEqual(soft.events[0].bounce, { kind: 'soft' });
    await rejects(verifier.verify(sign('[]')), 'payload');
    assert.throws(() => createLettermintWebhookVerifier({}), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /secret/,
    });
  });
});

describe('Webhooks Maileroo', () => {
  it('should verify the HMAC of the body, an event per recipient, once', async () => {
    const verifier = createMailerooWebhookVerifier({
      secret: 'mr-secret',
      replayStore: createMemoryReplayStore(),
    });
    const sign = (body) => ({
      body,
      headers: {
        'x-maileroo-signature': createHmac('sha256', 'mr-secret').update(body).digest('hex'),
      },
    });
    const payload = {
      event_id: 'ev-1',
      event_type: 'rejected',
      event_time: 1_800_000_000,
      message_id: '<x@maileroo>',
      message_reference_id: 'ref-1',
      tags: { tag1: 'orders', orderId: '42' },
      event_data: {
        from: ['shop@example.com'],
        to: ['bob@example.com', 'carol@example.com'],
        reject_reason: 'One or more of the recipients are on the suppression list.',
      },
    };
    const body = JSON.stringify(payload);
    const taken = await verifier.verify(sign(body));
    const { events } = taken;
    assert.strictEqual(events.length, 2);
    assert.deepStrictEqual(plain(events[1]), {
      provider: 'maileroo',
      channel: 'email',
      type: 'rejected',
      id: 'ev-1:1',
      messageId: 'ref-1',
      recipient: 'carol@example.com',
      occurredAt: new Date(1_800_000_000_000),
      reason: 'One or more of the recipients are on the suppression list.',
      tags: ['orders'],
      metadata: { orderId: '42' },
      raw: payload,
    });
    await taken.commit();
    await rejects(verifier.verify(sign(body)), 'replay');
    const cases = [
      ['accepted', 'accepted'],
      ['delivered', 'delivered'],
      ['deferred', 'deferred'],
      ['failed', 'bounced'],
      ['complained', 'complained'],
      ['opened', 'opened'],
      ['clicked', 'clicked'],
      ['later', 'unknown'],
    ];
    for (const [eventType, type] of cases) {
      const each = JSON.stringify({
        event_id: eventType,
        event_type: eventType,
        tags: null,
        event_data: {
          to: 'bob@example.com',
          reason: 'mailbox full',
          original_url: 'https://e.com/a',
        },
      });
      const result = await verifier.verify(sign(each));
      assert.strictEqual(result.events[0].type, type, eventType);
    }
    const failed = await verifier.verify(
      sign(
        JSON.stringify({
          event_id: 'f2',
          event_type: 'failed',
          event_data: { to: 'b@example.com', reason: 'no user' },
        }),
      ),
    );
    // Changed after the review: Maileroo does not say a failure is permanent.
    assert.deepStrictEqual(failed.events[0].bounce, {
      kind: 'undetermined',
      diagnostic: 'no user',
    });
    const nobody = await verifier.verify(
      sign(JSON.stringify({ event_id: 'n', event_type: 'opened' })),
    );
    assert.strictEqual(nobody.events[0].recipient, undefined);
    await rejects(
      verifier.verify({ body, headers: { 'x-maileroo-signature': 'beef' } }),
      'signature',
    );
    await rejects(verifier.verify(sign('{}')), 'payload');
    assert.throws(() => createMailerooWebhookVerifier({}), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /secret/,
    });
  });
});

describe('Webhooks SMTP2GO', () => {
  it('should verify Basic credentials, a body of JSON or of a form', async () => {
    const verifier = createSmtp2goWebhookVerifier({ username: 'hook', password: 'pw' });
    const record = {
      event: 'bounce',
      email_id: '1abc-2def',
      rcpt: 'bob@example.com',
      time: '2027-01-15T08:00:00Z',
      bounce: 'hard',
      message: '550 unknown user',
      host: 'mx.example.com',
      'X-Metadata-orderId': '42',
    };
    const body = JSON.stringify(record);
    const { events } = await verifier.verify({
      body,
      headers: { authorization: basic('hook', 'pw') },
    });
    assert.deepStrictEqual(plain(events[0]), {
      provider: 'smtp2go',
      channel: 'email',
      type: 'bounced',
      id: 'bounce:1abc-2def:bob@example.com:2027-01-15T08:00:00Z',
      messageId: '1abc-2def',
      recipient: 'bob@example.com',
      occurredAt: new Date('2027-01-15T08:00:00Z'),
      bounce: { kind: 'hard', diagnostic: '550 unknown user' },
      reason: '550 unknown user',
      tags: [],
      metadata: { orderId: '42' },
      raw: record,
    });
    await rejects(
      verifier.verify({ body, headers: { authorization: basic('hook', 'no') } }),
      'credentials',
    );
    const form = new URLSearchParams({
      event: 'click',
      email_id: 'e2',
      rcpt: 'carol@example.com',
      url: 'https://e.com/a',
      id: 'evt-9',
    }).toString();
    const clicked = await verifier.verify({
      body: form,
      headers: { authorization: basic('hook', 'pw') },
    });
    assert.strictEqual(clicked.events[0].type, 'clicked');
    assert.strictEqual(clicked.events[0].id, 'evt-9');
    assert.strictEqual(clicked.events[0].url, 'https://e.com/a');
    for (const [event, type] of [
      ['processed', 'accepted'],
      ['delivered', 'delivered'],
      ['reject', 'rejected'],
      ['spam', 'complained'],
      ['unsubscribe', 'unsubscribed'],
      ['open', 'opened'],
      ['resubscribe', 'unknown'],
    ]) {
      const each = await verifier.verify({
        body: JSON.stringify({ event }),
        headers: { authorization: basic('hook', 'pw') },
      });
      assert.strictEqual(each.events[0].type, type, event);
    }
    const soft = await verifier.verify({
      body: JSON.stringify({ event: 'bounce', bounce: 'soft' }),
      headers: { authorization: basic('hook', 'pw') },
    });
    assert.deepStrictEqual(soft.events[0].bounce, { kind: 'soft' });
    const unclear = await verifier.verify({
      body: JSON.stringify({ event: 'bounce' }),
      headers: { authorization: basic('hook', 'pw') },
    });
    assert.deepStrictEqual(unclear.events[0].bounce, { kind: 'undetermined' });
    await rejects(
      verifier.verify({ body: '{"event":', headers: { authorization: basic('hook', 'pw') } }),
      'payload',
    );
    await rejects(
      verifier.verify({
        body: Buffer.from([0xff]),
        headers: { authorization: basic('hook', 'pw') },
      }),
      'payload',
    );
    await rejects(
      verifier.verify({ body: 'nothing=1', headers: { authorization: basic('hook', 'pw') } }),
      'payload',
    );
    assert.throws(() => createSmtp2goWebhookVerifier({}), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /username is required/,
    });
  });
});

describe('Webhooks Azure', () => {
  it('should verify Event Grid events with the token, and hand the validation back', async () => {
    const verifier = createAzureWebhookVerifier({
      token: 'eg-token',
      replayStore: createMemoryReplayStore(),
    });
    const validation = [
      {
        id: 'v-1',
        eventType: 'Microsoft.EventGrid.SubscriptionValidationEvent',
        data: {
          validationCode: 'code-1',
          validationUrl: 'https://rp-eastus.eventgrid.azure.net/validate?x=1',
        },
      },
    ];
    const validated = await verifier.verify({
      body: JSON.stringify(validation),
      headers: { 'aeg-event-type': 'SubscriptionValidation' },
    });
    assert.deepStrictEqual(
      { events: validated.events, validation: validated.validation },
      {
        events: [],
        validation: { validationCode: 'code-1', validationUrl: validation[0].data.validationUrl },
      },
    );
    await rejects(
      verifier.verify({
        body: '[{"eventType":"Other"}]',
        headers: { 'aeg-event-type': 'SubscriptionValidation' },
      }),
      'payload',
    );
    const report = {
      id: 'eg-1',
      eventType: 'Microsoft.Communication.EmailDeliveryReportReceived',
      eventTime: '2027-01-15T08:00:01Z',
      data: {
        sender: 'DoNotReply@example.com',
        recipient: 'bob@example.com',
        messageId: 'op-1',
        status: 'Bounced',
        deliveryStatusDetails: { statusMessage: '550 mailbox unavailable' },
        deliveryAttemptTimeStamp: '2027-01-15T08:00:00Z',
      },
    };
    const click = {
      id: 'eg-2',
      eventType: 'Microsoft.Communication.EmailEngagementTrackingReportReceived',
      data: {
        recipient: 'bob@example.com',
        messageId: 'op-1',
        engagementType: 'click',
        engagementContext: 'https://e.com/a',
        userActionTimeStamp: '2027-01-15T09:00:00Z',
      },
    };
    const body = JSON.stringify([report, click, { eventType: 'no id' }]);
    const headers = { 'aeg-event-type': 'Notification', Authorization: 'Bearer eg-token' };
    const taken = await verifier.verify({ body, headers });
    const { events } = taken;
    assert.deepStrictEqual(plain(events[0]), {
      provider: 'azure',
      channel: 'email',
      type: 'bounced',
      id: 'eg-1',
      messageId: 'op-1',
      recipient: 'bob@example.com',
      occurredAt: new Date('2027-01-15T08:00:00Z'),
      bounce: { kind: 'undetermined', diagnostic: '550 mailbox unavailable' },
      reason: '550 mailbox unavailable',
      tags: [],
      metadata: {},
      raw: report,
    });
    assert.strictEqual(events[1].type, 'clicked');
    assert.strictEqual(events[1].url, 'https://e.com/a');
    await taken.commit();
    await rejects(verifier.verify({ body, headers }), 'replay');
    await rejects(
      verifier.verify({ body, headers: { 'aeg-event-type': 'Notification' } }),
      'credentials',
    );
    const statuses = [
      'Delivered',
      'Failed',
      'FilteredSpam',
      'Suppressed',
      'Quarantined',
      'Expanded',
    ];
    const many = [];
    for (const status of statuses) {
      many.push({
        id: `s-${status}`,
        eventType: 'Microsoft.Communication.EmailDeliveryReportReceived',
        data: { status },
      });
    }
    many.push({
      id: 's-view',
      eventType: 'Microsoft.Communication.EmailEngagementTrackingReportReceived',
      data: { engagementType: 'view' },
    });
    // Before: an engagement of any type but a click was an open.
    many.push({
      id: 's-forward',
      eventType: 'Microsoft.Communication.EmailEngagementTrackingReportReceived',
      data: { engagementType: 'forward' },
    });
    many.push({ id: 's-other', eventType: 'Microsoft.Communication.Other' });
    const typed = await verifier.verify({ body: JSON.stringify(many), headers });
    assert.deepStrictEqual(
      typed.events.map((event) => event.type),
      [
        'delivered',
        'bounced',
        'bounced',
        'rejected',
        // Quarantined: held by the recipient's system, not tried again.
        'unknown',
        'unknown',
        'opened',
        'unknown',
        'unknown',
      ],
    );
    await rejects(verifier.verify({ body: '{}', headers }), 'payload');
    const custom = createAzureWebhookVerifier({
      token: 't',
      header: 'x-webhook-token',
      replayStore: null,
    });
    const ok = await custom.verify({ body: '[]', headers: { 'x-webhook-token': 't' } });
    assert.deepStrictEqual(ok.events, []);
    assert.throws(() => createAzureWebhookVerifier({}), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /token is required/,
    });
  });

  it('should send a validation nowhere but Event Grid, and check a token it carries', async () => {
    // Before: the validation was parsed with no check and its validationUrl
    // handed back as given, so an application that fetched it could be sent to
    // any address.
    const verifier = createAzureWebhookVerifier({ token: 'eg-token', replayStore: null });
    const validation = (data) => ({
      body: JSON.stringify([
        { eventType: 'Microsoft.EventGrid.SubscriptionValidationEvent', data },
      ]),
      headers: { 'aeg-event-type': 'SubscriptionValidation' },
    });
    const url = 'https://rp-eastus2.eventgrid.azure.net:553/eventsubscriptions/s/validate?id=1';
    const good = await verifier.verify(validation({ validationCode: 'c', validationUrl: url }));
    assert.strictEqual(good.validation.validationUrl, url);
    const codeOnly = await verifier.verify(validation({ validationCode: 'c' }));
    assert.strictEqual(codeOnly.validation.validationUrl, undefined);
    for (const validationUrl of [
      'http://rp-eastus2.eventgrid.azure.net/validate',
      'https://169.254.169.254/latest/meta-data',
      'https://eventgrid.azure.net.example.com/validate',
      'https://user@rp.eventgrid.azure.net/validate',
      'not a url',
    ]) {
      await rejects(verifier.verify(validation({ validationCode: 'c', validationUrl })), 'payload');
    }
    await rejects(verifier.verify(validation({ validationUrl: url })), 'payload');
    const signed = validation({ validationCode: 'c' });
    await rejects(
      verifier.verify({ ...signed, headers: { ...signed.headers, authorization: 'Bearer other' } }),
      'credentials',
    );
    const withToken = await verifier.verify({
      ...signed,
      headers: { ...signed.headers, authorization: 'Bearer eg-token' },
    });
    assert.strictEqual(withToken.validation.validationCode, 'c');
  });
});
