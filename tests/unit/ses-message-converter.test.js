// Ported from upyo v0.7.0 (packages/ses/src/message-converter.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createMessage } = require('../../src/core/message.js');
const { convertMessage } = require('../../src/ses/message-converter.js');
const { createSesConfig } = require('../../src/ses/config.js');

describe('convertMessage', () => {
  it('should handle simple text message', async () => {
    const config = createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
    });

    const message = createMessage({
      from: 'sender@example.com',
      to: 'recipient@example.com',
      subject: 'Test Subject',
      content: { text: 'Hello World!' },
    });

    const sesMessage = await convertMessage(message, config);

    assert.equal(sesMessage.FromEmailAddress, 'sender@example.com');
    assert.deepEqual(sesMessage.Destination.ToAddresses, ['recipient@example.com']);
    assert.equal(sesMessage.Content.Simple?.Subject.Data, 'Test Subject');
    assert.equal(sesMessage.Content.Simple?.Body.Text?.Data, 'Hello World!');
    assert.equal(sesMessage.Content.Simple?.Body.Html, undefined);
  });

  it('should handle HTML message with text fallback', async () => {
    const config = createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
    });

    const message = createMessage({
      from: 'sender@example.com',
      to: 'recipient@example.com',
      subject: 'HTML Test',
      content: {
        html: '<h1>Hello World!</h1>',
        text: 'Hello World!',
      },
    });

    const sesMessage = await convertMessage(message, config);

    assert.equal(sesMessage.Content.Simple?.Body.Html?.Data, '<h1>Hello World!</h1>');
    assert.equal(sesMessage.Content.Simple?.Body.Text?.Data, 'Hello World!');
  });

  it('should handle multiple recipients', async () => {
    const config = createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
    });

    const message = createMessage({
      from: 'sender@example.com',
      to: ['recipient1@example.com', 'recipient2@example.com'],
      cc: 'cc@example.com',
      bcc: ['bcc1@example.com', 'bcc2@example.com'],
      subject: 'Multiple Recipients',
      content: { text: 'Hello Everyone!' },
    });

    const sesMessage = await convertMessage(message, config);

    assert.deepEqual(sesMessage.Destination.ToAddresses, [
      'recipient1@example.com',
      'recipient2@example.com',
    ]);
    assert.deepEqual(sesMessage.Destination.CcAddresses, ['cc@example.com']);
    assert.deepEqual(sesMessage.Destination.BccAddresses, ['bcc1@example.com', 'bcc2@example.com']);
  });

  it('should handle reply-to addresses', async () => {
    const config = createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
    });

    const message = createMessage({
      from: 'sender@example.com',
      to: 'recipient@example.com',
      replyTo: ['reply1@example.com', 'reply2@example.com'],
      subject: 'Reply-To Test',
      content: { text: 'Hello!' },
    });

    const sesMessage = await convertMessage(message, config);

    assert.deepEqual(sesMessage.ReplyToAddresses, ['reply1@example.com', 'reply2@example.com']);
  });

  it('should handle tags and priority', async () => {
    const config = createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
      defaultTags: { environment: 'test' },
    });

    const message = createMessage({
      from: 'sender@example.com',
      to: 'recipient@example.com',
      subject: 'Tagged Message',
      content: { text: 'Hello!' },
      tags: ['newsletter', 'marketing'],
      priority: 'high',
    });

    const sesMessage = await convertMessage(message, config);

    const tags = sesMessage.Tags || [];

    assert.ok(tags.some((tag) => tag.Name === 'category' && tag.Value === 'newsletter'));
    assert.ok(tags.some((tag) => tag.Name === 'category' && tag.Value === 'marketing'));
    assert.ok(tags.some((tag) => tag.Name === 'priority' && tag.Value === 'high'));
    assert.ok(tags.some((tag) => tag.Name === 'environment' && tag.Value === 'test'));
  });

  it('should handle configuration set', async () => {
    const config = createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
      configurationSetName: 'test-config-set',
    });

    const message = createMessage({
      from: 'sender@example.com',
      to: 'recipient@example.com',
      subject: 'Config Set Test',
      content: { text: 'Hello!' },
    });

    const sesMessage = await convertMessage(message, config);

    assert.equal(sesMessage.ConfigurationSetName, 'test-config-set');
  });

  it('should handle named addresses', async () => {
    const config = createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
    });

    const message = createMessage({
      from: { address: 'sender@example.com', name: 'John Sender' },
      to: { address: 'recipient@example.com', name: 'Jane Recipient' },
      subject: 'Named Addresses',
      content: { text: 'Hello!' },
    });

    const sesMessage = await convertMessage(message, config);

    assert.equal(sesMessage.FromEmailAddress, '"John Sender" <sender@example.com>');
    assert.deepEqual(sesMessage.Destination.ToAddresses, [
      '"Jane Recipient" <recipient@example.com>',
    ]);
  });

  it('should handle attachments', async () => {
    const config = createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
    });

    const attachment = {
      inline: false,
      filename: 'test.txt',
      content: Promise.resolve(new Uint8Array([72, 101, 108, 108, 111])), // "Hello"
      contentType: 'text/plain',
      contentId: 'test-content-id',
    };

    const message = createMessage({
      from: 'sender@example.com',
      to: 'recipient@example.com',
      subject: 'Test with Attachment',
      content: { text: 'Message with attachment' },
      attachments: [attachment],
    });

    const sesMessage = await convertMessage(message, config);

    assert.ok(sesMessage.Content.Simple?.Attachments);
    assert.equal(sesMessage.Content.Simple.Attachments.length, 1);

    const sesAttachment = sesMessage.Content.Simple.Attachments[0];
    assert.equal(sesAttachment.FileName, 'test.txt');
    assert.equal(sesAttachment.ContentType, 'text/plain');
    assert.equal(sesAttachment.ContentDisposition, 'ATTACHMENT');
    assert.equal(sesAttachment.ContentId, 'test-content-id');
    assert.equal(sesAttachment.ContentTransferEncoding, 'BASE64');
    assert.equal(sesAttachment.RawContent, btoa('Hello'));
  });

  const CALENDAR_ICS =
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:1@example.com',
      'SUMMARY:Lunch',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n') + '\r\n';

  const CALENDAR_BASE64 = btoa(CALENDAR_ICS);

  const AGENDA_ATTACHMENT = {
    inline: false,
    filename: 'agenda.txt',
    content: new TextEncoder().encode('agenda'),
    contentType: 'text/plain',
    contentId: '',
  };

  const calendarTestConfig = () => {
    return createSesConfig({
      authentication: {
        type: 'credentials',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
    });
  };

  it('should carry the calendar as an invite.ics attachment', async () => {
    const config = calendarTestConfig();
    const message = createMessage({
      from: 'organizer@example.com',
      to: 'attendee@example.net',
      subject: 'Lunch',
      content: { text: 'Lunch on Wednesday.' },
      calendar: { method: 'REQUEST', content: CALENDAR_ICS },
    });

    const sesMessage = await convertMessage(message, config);
    const attachments = sesMessage.Content.Simple?.Attachments;

    assert.equal(attachments?.length, 1);
    assert.equal(attachments?.[0].FileName, 'invite.ics');
    assert.equal(attachments?.[0].ContentType, 'text/calendar; charset=utf-8; method=REQUEST');
    assert.equal(attachments?.[0].ContentDisposition, 'ATTACHMENT');
    assert.equal(attachments?.[0].RawContent, CALENDAR_BASE64);
    // SES rejects an empty content ID, and this part has none.
    assert.ok(!('ContentId' in (attachments?.[0] ?? {})));
  });

  it('should place the invitation ahead of the other attachments', async () => {
    const config = calendarTestConfig();
    const message = createMessage({
      from: 'organizer@example.com',
      to: 'attendee@example.net',
      subject: 'Lunch',
      content: { text: 'Lunch on Wednesday.' },
      calendar: { method: 'REQUEST', content: CALENDAR_ICS },
      attachments: [AGENDA_ATTACHMENT],
    });

    const sesMessage = await convertMessage(message, config);

    assert.deepEqual(
      sesMessage.Content.Simple?.Attachments?.map((a) => a.FileName),
      ['invite.ics', 'agenda.txt'],
    );
  });

  it('should reject calendar content that never passed createMessage()', async () => {
    const config = calendarTestConfig();
    const message = {
      ...createMessage({
        from: 'organizer@example.com',
        to: 'attendee@example.net',
        subject: 'Lunch',
        content: { text: 'Lunch.' },
      }),
      calendar: { method: 'REQUEST', content: 'not a calendar' },
    };

    await assert.rejects(() => convertMessage(message, config), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_MESSAGE',
    });
  });
});
