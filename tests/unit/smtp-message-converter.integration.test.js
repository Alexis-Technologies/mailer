// Ported from upyo v0.7.0 (packages/smtp/src/message-converter.integration.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { describe, it } = require('node:test');
// Changed after the port: convertMessage, which src/ no longer uses (it streams
// a message), is a test helper now.
const { convertMessage } = require('../helpers/smtp/convert-message.js');

// Changed in the port: the transfer encoding of a text body is chosen by its
// content, as nodemailer chooses it, so the tests of a body read it decoded.
const encodingOf = (raw) => /Content-Transfer-Encoding: (\S+)/.exec(raw)[1];
const bodyOf = (raw) => {
  const body = raw.slice(raw.indexOf('\r\n\r\n') + 4);
  const encoding = encodingOf(raw);
  if (encoding === 'base64') {
    return Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8');
  }
  if (encoding !== 'quoted-printable') return body;
  const bytes = body
    .replace(/=\r\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
};

describe('Message Converter Integration Tests', () => {
  const createTestMessage = (overrides = {}) => ({
    sender: { name: 'John Doe', address: 'john@example.com' },
    recipients: [{ name: 'Jane Doe', address: 'jane@example.com' }],
    ccRecipients: [],
    bccRecipients: [],
    replyRecipients: [],
    subject: 'Test Subject',
    content: { text: 'Hello, World!' },
    attachments: [],
    priority: 'normal',
    tags: [],
    headers: new Headers(),
    ...overrides,
  });

  describe('Basic Message Conversion', () => {
    it('should convert simple text message to SMTP format', async () => {
      const message = createTestMessage();
      const result = await convertMessage(message);

      // Test envelope
      assert.strictEqual(result.envelope.from, 'john@example.com');
      assert.deepStrictEqual(result.envelope.to, ['jane@example.com']);
      assert.equal(result.requiresSmtpUtf8, false);

      // Test raw message structure
      const lines = result.raw.split('\r\n');
      assert.ok(lines.some((line) => line.startsWith('From: John Doe <john@example.com>')));
      assert.ok(lines.some((line) => line.startsWith('To: Jane Doe <jane@example.com>')));
      assert.ok(lines.some((line) => line.startsWith('Subject: Test Subject')));
      assert.ok(lines.some((line) => line.startsWith('Date:')));
      assert.ok(lines.some((line) => line.startsWith('Message-ID:')));
      assert.ok(lines.some((line) => line === 'MIME-Version: 1.0'));
      assert.ok(result.raw.includes('Hello, World!'));
    });

    it('should handle multiple recipients in envelope', async () => {
      const message = createTestMessage({
        recipients: [{ address: 'jane@example.com' }, { address: 'bob@example.com' }],
        ccRecipients: [{ address: 'cc@example.com' }],
        bccRecipients: [{ address: 'bcc@example.com' }],
      });

      const result = await convertMessage(message);

      // Envelope should include all recipients
      assert.deepStrictEqual(result.envelope.to, [
        'jane@example.com',
        'bob@example.com',
        'cc@example.com',
        'bcc@example.com',
      ]);

      // Raw message should only show To and Cc headers (not BCC)
      assert.ok(result.raw.includes('To: jane@example.com, bob@example.com'));
      assert.ok(result.raw.includes('Cc: cc@example.com'));
      assert.ok(!result.raw.includes('Bcc:')); // BCC should not appear in headers
    });

    it('should fold long recipient headers', async () => {
      const recipients = Array.from({ length: 60 }, (_, index) => ({
        address: `recipient-${index.toString().padStart(3, '0')}@example.com`,
      }));
      const result = await convertMessage(createTestMessage({ recipients }));
      const headerSection = result.raw.split('\r\n\r\n', 1)[0];

      for (const line of headerSection.split('\r\n')) {
        assert.ok(line.length <= 998, `Header line is ${line.length} characters long.`);
      }

      const unfoldedHeaders = headerSection.replace(/\r\n[ \t]+/g, ' ');
      assert.ok(
        unfoldedHeaders.includes(
          `To: ${recipients.map((recipient) => recipient.address).join(', ')}`,
        ),
      );
    });

    it('should preserve whitespace when folding headers', async () => {
      const subject = `${'word  '.repeat(20)}word`;
      const result = await convertMessage(createTestMessage({ subject }));
      const subjectHeader = result.raw
        .split('\r\n\r\n', 1)[0]
        .split('\r\n')
        .filter((line) => line.startsWith('Subject: ') || /^[ \t]/.test(line))
        .join('\r\n');

      assert.equal(subjectHeader.replace(/\r\n/g, ''), `Subject: ${subject}`);
    });

    it('should not create whitespace-only continuation lines', async () => {
      const subject = `${'word '.repeat(20)}${' '.repeat(21)}`;
      const result = await convertMessage(createTestMessage({ subject }));
      const headerSection = result.raw.split('\r\n\r\n', 1)[0];

      assert.ok(!headerSection.split('\r\n').some((line) => /^\s+$/.test(line)));
    });
  });

  describe('Content Type Handling', () => {
    it('should create single-part HTML message', async () => {
      const message = createTestMessage({
        content: { html: '<h1>Hello</h1><p>World!</p>' },
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('Content-Type: text/html; charset=utf-8'));
      // Changed in the port: short ASCII goes 7bit.
      assert.ok(result.raw.includes('Content-Transfer-Encoding: 7bit'));
      assert.ok(result.raw.includes('<h1>Hello</h1><p>World!</p>'));
      assert.ok(!result.raw.includes('multipart'));
    });

    it('should create multipart/alternative for mixed content', async () => {
      const message = createTestMessage({
        content: {
          text: 'Hello World in plain text',
          html: '<h1>Hello World</h1><p>in HTML</p>',
        },
      });

      const result = await convertMessage(message);

      // Should be multipart/alternative
      assert.ok(result.raw.includes('Content-Type: multipart/alternative'));

      // Should contain both content types
      assert.ok(result.raw.includes('Content-Type: text/plain; charset=utf-8'));
      assert.ok(result.raw.includes('Content-Type: text/html; charset=utf-8'));

      // Should contain both content versions
      assert.ok(result.raw.includes('Hello World in plain text'));
      assert.ok(result.raw.includes('<h1>Hello World</h1>'));

      // Should have proper boundary structure
      const boundaryMatch = result.raw.match(/boundary="([^"]+)"/);
      assert.ok(boundaryMatch);
      const boundary = boundaryMatch[1];
      assert.ok(result.raw.includes(`--${boundary}`));
      assert.ok(result.raw.includes(`--${boundary}--`));
    });
  });

  describe('Attachment Handling', () => {
    it('should create multipart/mixed with single attachment', async () => {
      const attachmentContent = new TextEncoder().encode('File content here');
      const message = createTestMessage({
        attachments: [
          {
            filename: 'test.txt',
            content: attachmentContent,
            contentType: 'text/plain',
            contentId: 'test-file',
            inline: false,
          },
        ],
      });

      const result = await convertMessage(message);

      // Should be multipart/mixed
      assert.ok(result.raw.includes('Content-Type: multipart/mixed'));

      // Should contain attachment headers
      assert.ok(result.raw.includes('Content-Type: text/plain; name="test.txt"'));
      assert.ok(result.raw.includes('Content-Transfer-Encoding: base64'));
      assert.ok(result.raw.includes('Content-Disposition: attachment; filename="test.txt"'));

      // Should contain base64 encoded content
      const expectedBase64 = btoa(String.fromCharCode(...attachmentContent));
      assert.ok(result.raw.includes(expectedBase64));
    });

    it('should handle inline attachments with Content-ID', async () => {
      const imageContent = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // PNG signature
      const message = createTestMessage({
        attachments: [
          {
            filename: 'image.png',
            content: imageContent,
            contentType: 'image/png',
            contentId: 'embedded-image',
            inline: true,
          },
        ],
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('Content-Type: image/png; name="image.png"'));
      assert.ok(result.raw.includes('Content-Disposition: inline; filename="image.png"'));
      assert.ok(result.raw.includes('Content-ID: <embedded-image>'));
    });

    it('should handle mixed content with attachments', async () => {
      const attachmentContent = new TextEncoder().encode('Attachment data');
      const message = createTestMessage({
        content: {
          text: 'Text version',
          html: '<p>HTML version</p>',
        },
        attachments: [
          {
            filename: 'document.pdf',
            content: attachmentContent,
            contentType: 'application/pdf',
            contentId: 'doc',
            inline: false,
          },
        ],
      });

      const result = await convertMessage(message);

      // Should be multipart/mixed at top level
      assert.ok(result.raw.includes('Content-Type: multipart/mixed'));

      // Should contain nested multipart/alternative for content
      assert.ok(result.raw.includes('Content-Type: multipart/alternative'));

      // Should contain all parts
      assert.ok(result.raw.includes('Text version'));
      assert.ok(result.raw.includes('<p>HTML version</p>'));
      assert.ok(result.raw.includes('Content-Type: application/pdf; name="document.pdf"'));
    });

    it('should fold MIME parameters for long filenames', async () => {
      const filename = `${'long-file-name-'.repeat(90)}.txt`;
      const result = await convertMessage(
        createTestMessage({
          attachments: [
            {
              filename,
              content: new Uint8Array([1, 2, 3]),
              contentType: 'application/octet-stream',
              contentId: 'long-filename',
              inline: false,
            },
          ],
        }),
      );

      for (const line of result.raw.split('\r\n')) {
        assert.ok(line.length <= 998, `Message line is ${line.length} characters long.`);
      }
      assert.ok(result.raw.includes("name*0*=UTF-8''"));
      assert.ok(result.raw.includes("filename*0*=UTF-8''"));
    });
  });

  describe('Header Encoding', () => {
    it('should detect internationalized mailbox addresses', async () => {
      const sender = await convertMessage(
        createTestMessage({
          sender: { address: 'josé@example.com' },
        }),
      );
      const recipient = await convertMessage(
        createTestMessage({
          bccRecipients: [{ address: '用户@example.com' }],
        }),
      );
      const replyTo = await convertMessage(
        createTestMessage({
          replyRecipients: [{ address: 'support@例え.テスト' }],
        }),
      );

      assert.equal(sender.requiresSmtpUtf8, true);
      assert.equal(recipient.requiresSmtpUtf8, true);
      // Changed in the port: a domain beyond ASCII under an ASCII local part
      // goes as its A-label, which needs no SMTPUTF8.
      assert.equal(replyTo.requiresSmtpUtf8, false);
      assert.ok(replyTo.raw.includes('Reply-To: support@xn--r8jz45g.xn--zckzah'));
      assert.ok(sender.raw.includes('From: josé@example.com'));
    });

    it('should detect a Unicode value in a verbatim header', async () => {
      const messageId = await convertMessage(
        createTestMessage({
          headers: new Headers({ 'Message-ID': '<ünicode@example.com>' }),
        }),
      );
      const references = await convertMessage(
        createTestMessage({
          headers: new Headers({ References: '<ünicode@example.com>' }),
        }),
      );

      assert.ok(messageId.requiresSmtpUtf8);
      assert.ok(references.requiresSmtpUtf8);
      assert.ok(messageId.raw.includes('Message-ID: <ünicode@example.com>'));
    });

    it('should not require SMTPUTF8 for a Unicode attachment filename', async () => {
      const result = await convertMessage(
        createTestMessage({
          attachments: [
            {
              inline: false,
              filename: '보고서.txt',
              content: new TextEncoder().encode('hi'),
              contentType: 'text/plain',
              contentId: 'report@example.com',
            },
          ],
        }),
      );

      assert.ok(!result.requiresSmtpUtf8);
    });

    it('should not require SMTPUTF8 for Unicode display names', async () => {
      const result = await convertMessage(
        createTestMessage({
          sender: { name: 'José', address: 'jose@example.com' },
          recipients: [{ name: '用户', address: 'user@example.com' }],
        }),
      );

      assert.equal(result.requiresSmtpUtf8, false);
      assert.ok(result.raw.includes('From: =?UTF-8?B?'));
      assert.ok(result.raw.includes('To: =?UTF-8?B?'));
    });

    it('should encode non-ASCII headers with RFC 2047', async () => {
      const message = createTestMessage({
        sender: { name: '김철수', address: 'kim@example.com' },
        recipients: [{ name: '박영희', address: 'park@example.com' }],
        subject: '한글 제목입니다',
      });

      const result = await convertMessage(message);

      // Should use RFC 2047 encoding for non-ASCII characters in subject
      assert.ok(result.raw.includes('Subject: =?UTF-8?B?'));
    });

    it('should leave ASCII headers unchanged', async () => {
      const message = createTestMessage({
        subject: 'Plain ASCII Subject',
        sender: { name: 'John Doe', address: 'john@example.com' },
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('Subject: Plain ASCII Subject'));
      assert.ok(result.raw.includes('From: John Doe <john@example.com>'));
      assert.ok(!result.raw.includes('=?UTF-8?B?'));
    });

    it('should handle very long Korean subject lines', async () => {
      const longSubject = '이것은 매우 긴 한국어 제목입니다. '.repeat(5) + '테스트 메시지입니다.';
      const message = createTestMessage({
        subject: longSubject,
      });

      const result = await convertMessage(message);

      // Should encode with RFC 2047 and handle long lines
      assert.ok(result.raw.includes('Subject: =?UTF-8?B?'));

      // Should not exceed recommended line length
      const subjectLines = result.raw.split('\r\n').filter((line) => line.startsWith('Subject:'));
      assert.ok(subjectLines.length >= 1);
    });

    it('should keep UTF-8 characters within one encoded word', async () => {
      const subject = '😀'.repeat(40);
      const result = await convertMessage(createTestMessage({ subject }));
      const unfoldedHeaders = result.raw.split('\r\n\r\n', 1)[0].replace(/\r\n[ \t]+/g, ' ');
      const subjectLine = unfoldedHeaders
        .split('\r\n')
        .find((line) => line.startsWith('Subject: '));

      assert.ok(subjectLine);
      const encodedWords = [...subjectLine.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
      assert.ok(encodedWords.length > 1);

      const decoder = new TextDecoder('utf-8', { fatal: true });
      const decodedWords = encodedWords.map((match) =>
        decoder.decode(Buffer.from(match[1], 'base64')),
      );

      assert.strictEqual(decodedWords.join(''), subject);
    });

    it('should handle mixed CJK characters in sender names', async () => {
      const message = createTestMessage({
        sender: {
          name: '田中太郎 김철수 Wang Wei',
          address: 'mixed@example.com',
        },
        subject: 'Mixed CJK Test',
      });

      const result = await convertMessage(message);

      // Should encode sender name with mixed CJK characters
      assert.ok(result.raw.includes('From: =?UTF-8?B?'));
      assert.ok(result.raw.includes('Subject: Mixed CJK Test'));
    });

    it('should handle Japanese characters in headers', async () => {
      const message = createTestMessage({
        sender: { name: '田中太郎', address: 'tanaka@example.com' },
        subject: 'こんにちは、世界！',
      });

      const result = await convertMessage(message);

      // Should encode Japanese characters
      assert.ok(result.raw.includes('From: =?UTF-8?B?'));
      assert.ok(result.raw.includes('Subject: =?UTF-8?B?'));
    });

    it('should handle Chinese characters in headers', async () => {
      const message = createTestMessage({
        sender: { name: '王伟', address: 'wang@example.com' },
        subject: '你好，世界！',
      });

      const result = await convertMessage(message);

      // Should encode Chinese characters
      assert.ok(result.raw.includes('From: =?UTF-8?B?'));
      assert.ok(result.raw.includes('Subject: =?UTF-8?B?'));
    });

    it('should handle emoji in headers', async () => {
      const message = createTestMessage({
        sender: { name: 'John Doe 😀', address: 'john@example.com' },
        subject: 'Hello 👋 World 🌍',
      });

      const result = await convertMessage(message);

      // Should encode emoji characters
      assert.ok(result.raw.includes('From: =?UTF-8?B?'));
      assert.ok(result.raw.includes('Subject: =?UTF-8?B?'));
    });

    it('should handle custom headers with ASCII characters', async () => {
      const headers = new Headers();
      headers.set('X-Custom-Header', 'Custom Value');
      headers.set('X-Mailer', 'Test Mailer');
      headers.set('X-Custom-Info', 'ASCII Info');

      const message = createTestMessage({ headers });
      const result = await convertMessage(message);

      // Should include all custom headers without encoding (ASCII only)
      // Changed in the port: a custom field name is written capitalized, as nodemailer writes it.
      assert.ok(result.raw.includes('X-Custom-Header: Custom Value'));
      assert.ok(result.raw.includes('X-Mailer: Test Mailer'));
      assert.ok(result.raw.includes('X-Custom-Info: ASCII Info'));
    });

    it('should preserve long structured ASCII header values', async () => {
      const messageId = `<${'a'.repeat(100)}@example.com>`;
      const headers = new Headers({ 'In-Reply-To': messageId });
      const result = await convertMessage(createTestMessage({ headers }));

      assert.ok(result.raw.includes(`In-Reply-To: ${messageId}`));
      assert.ok(!result.raw.includes('In-Reply-To: =?UTF-8?B?'));
    });

    it('should reject custom header tokens beyond the hard limit', async () => {
      const headers = new Headers({ 'X-Token': 'a'.repeat(1_000) });

      await assert.rejects(() => convertMessage(createTestMessage({ headers })), {
        name: 'MailerRangeError',
        code: 'ALX_ERR_LIMIT_EXCEEDED',
      });
    });

    it('should encode only display name in German umlaut addresses', async () => {
      const message = createTestMessage({
        sender: { name: 'German ÄÖÜ', address: 'info@example.com' },
        recipients: [{ name: 'Müller Ümlauts', address: 'user@example.com' }],
        ccRecipients: [{ name: 'Größer', address: 'cc@example.com' }],
        replyRecipients: [
          {
            name: 'Straße Info',
            address: 'reply@example.com',
          },
        ],
      });

      const result = await convertMessage(message);

      // Should encode display names but leave email addresses unencoded
      assert.ok(result.raw.includes('From: =?UTF-8?B?'));
      assert.ok(result.raw.includes('<info@example.com>'));
      assert.ok(result.raw.includes('To: =?UTF-8?B?'));
      assert.ok(result.raw.includes('<user@example.com>'));
      assert.ok(result.raw.includes('Cc: =?UTF-8?B?'));
      assert.ok(result.raw.includes('<cc@example.com>'));
      assert.ok(result.raw.includes('Reply-To: =?UTF-8?B?'));
      assert.ok(result.raw.includes('<reply@example.com>'));

      // Email addresses should NOT be encoded
      assert.ok(!result.raw.includes('=?UTF-8?B?aW5mb0BleGFtcGxlLmNvbQ==?=')); // base64 of "info@example.com"
      assert.ok(!result.raw.includes('=?UTF-8?B?dXNlckBleGFtcGxlLmNvbQ==?=')); // base64 of "user@example.com"
    });

    it('should not encode addresses without display names', async () => {
      const message = createTestMessage({
        sender: { address: 'sender@example.com' },
        recipients: [{ address: 'recipient@example.com' }],
      });

      const result = await convertMessage(message);

      // Should not use any encoding for plain email addresses
      assert.ok(result.raw.includes('From: sender@example.com'));
      assert.ok(result.raw.includes('To: recipient@example.com'));
      assert.ok(!result.raw.includes('=?UTF-8?B?'));
    });
  });

  describe('Content Encoding', () => {
    it('should use quoted-printable for text content', async () => {
      const message = createTestMessage({
        content: { text: 'Hello, 世界! This contains non-ASCII characters.' },
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('Content-Transfer-Encoding: quoted-printable'));

      // Should encode non-ASCII characters as quoted-printable
      assert.ok(result.raw.includes('=E4=B8=96=E7=95=8C')); // 世界 in UTF-8 quoted-printable
    });

    it('should handle special characters in quoted-printable', async () => {
      // Changed in the port: 'End=' alone goes 7bit; a Latin text beyond
      // ASCII goes quoted-printable.
      const message = createTestMessage({
        content: { text: 'Café End=' },
      });

      const result = await convertMessage(message);

      // Should escape equals at end of line
      assert.equal(encodingOf(result.raw), 'quoted-printable');
      assert.ok(result.raw.includes('=3D')); // Escaped equals
    });

    it('should properly encode Korean characters in content', async () => {
      const message = createTestMessage({
        content: { text: '안녕하세요! 이것은 한국어 테스트입니다.' },
      });

      const result = await convertMessage(message);

      // Changed in the port: text with more Hangul than Latin goes Base64.
      assert.ok(result.raw.includes('Content-Transfer-Encoding: base64'));
      assert.equal(bodyOf(result.raw), '안녕하세요! 이것은 한국어 테스트입니다.');
    });

    it('should handle mixed ASCII and CJK characters', async () => {
      const message = createTestMessage({
        content: {
          text: 'Hello 안녕하세요! This is a mixed text 한국어 test.',
        },
      });

      const result = await convertMessage(message);

      // Should contain both ASCII and encoded CJK characters
      assert.ok(result.raw.includes('Hello '));
      assert.ok(result.raw.includes('=EC=95=88=EB=85=95=ED=95=98=EC=84=B8=EC=9A=94!'));
      assert.ok(result.raw.includes(' This is a mixed text '));
      assert.ok(result.raw.includes('=ED=95=9C=EA=B5=AD=EC=96=B4'));
      assert.ok(result.raw.includes(' test.'));
    });

    it('should handle long lines with CJK characters', async () => {
      const longKoreanText = '이것은 매우 긴 한국어 텍스트입니다. '.repeat(10);
      const message = createTestMessage({
        content: { text: longKoreanText },
      });

      const result = await convertMessage(message);

      // Changed in the port: Base64, wrapped at 76 columns.
      assert.equal(encodingOf(result.raw), 'base64');
      const lines = result.raw.slice(result.raw.indexOf('\r\n\r\n') + 4).split('\r\n');
      assert.ok(lines.every((line) => line.length <= 76));
      assert.equal(bodyOf(result.raw), longKoreanText);
    });

    it('should handle Japanese and Chinese characters', async () => {
      const message = createTestMessage({
        content: { text: 'こんにちは 你好 안녕하세요' },
      });

      const result = await convertMessage(message);

      // Changed in the port: Base64 rather than quoted-printable.
      assert.equal(encodingOf(result.raw), 'base64');
      assert.equal(bodyOf(result.raw), 'こんにちは 你好 안녕하세요');
    });

    it('should handle emoji and special Unicode characters', async () => {
      const message = createTestMessage({
        content: { text: 'Hello 👋 世界 🌍 한국어 💬' },
      });

      const result = await convertMessage(message);

      // Changed in the port: Base64 rather than quoted-printable.
      assert.equal(encodingOf(result.raw), 'base64');
      assert.equal(bodyOf(result.raw), 'Hello 👋 世界 🌍 한국어 💬');
    });

    it('should handle line breaks with CJK characters', async () => {
      const message = createTestMessage({
        content: { text: '첫 번째 줄\n두 번째 줄\r\n세 번째 줄' },
      });

      const result = await convertMessage(message);

      // Changed in the port: the bare LF becomes CRLF, the canonical line
      // break of a text body, and the text goes Base64.
      assert.equal(encodingOf(result.raw), 'base64');
      assert.equal(bodyOf(result.raw), '첫 번째 줄\r\n두 번째 줄\r\n세 번째 줄');
    });
  });

  describe('Priority and Custom Headers', () => {
    it('should add priority headers for high priority', async () => {
      const message = createTestMessage({
        priority: 'high',
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('X-Priority: 1'));
      assert.ok(result.raw.includes('X-MSMail-Priority: High'));
    });

    it('should add priority headers for low priority', async () => {
      const message = createTestMessage({
        priority: 'low',
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('X-Priority: 5'));
      assert.ok(result.raw.includes('X-MSMail-Priority: Low'));
    });

    it('should not add priority headers for normal priority', async () => {
      const message = createTestMessage({
        priority: 'normal',
      });

      const result = await convertMessage(message);

      assert.ok(!result.raw.includes('X-Priority:'));
      assert.ok(!result.raw.includes('X-MSMail-Priority:'));
    });

    it('should include custom headers', async () => {
      const headers = new Headers();
      headers.set('X-Custom-Header', 'Custom Value');
      headers.set('X-Mailer', 'Test Mailer');
      headers.set('X-ASCII-Header', 'ASCII Value');

      const message = createTestMessage({ headers });
      const result = await convertMessage(message);

      // Changed in the port: a custom field name is written capitalized, as nodemailer writes it.
      assert.ok(result.raw.includes('X-Custom-Header: Custom Value'));
      assert.ok(result.raw.includes('X-Mailer: Test Mailer'));
      assert.ok(result.raw.includes('X-Ascii-Header: ASCII Value'));
    });

    it('should handle reply-to addresses', async () => {
      const message = createTestMessage({
        replyRecipients: [
          { name: 'Support', address: 'support@example.com' },
          { address: 'noreply@example.com' },
        ],
      });

      const result = await convertMessage(message);

      assert.ok(
        result.raw.includes('Reply-To: Support <support@example.com>, noreply@example.com'),
      );
    });
  });

  describe('Header Deduplication', () => {
    const headerLines = (raw) => raw.split('\r\n\r\n')[0].split('\r\n');

    const occurrences = (raw, name) =>
      headerLines(raw)
        .filter((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`))
        .map((line) => line.slice(line.indexOf(':') + 1).trim());

    it('should let custom headers override the generated Message-ID', async () => {
      const headers = new Headers({ 'Message-ID': '<123@example.com>' });
      const result = await convertMessage(createTestMessage({ headers }));

      assert.deepStrictEqual(occurrences(result.raw, 'Message-ID'), ['<123@example.com>']);
      assert.ok(!result.raw.includes('@upyo.local'));
    });

    it('should let custom headers override the generated Date', async () => {
      const date = 'Tue, 01 Sep 2026 10:00:00 +0000';
      const headers = new Headers({ Date: date });
      const result = await convertMessage(createTestMessage({ headers }));

      assert.deepStrictEqual(occurrences(result.raw, 'Date'), [date]);
    });

    it('should match overridable headers case-insensitively', async () => {
      const headers = new Headers({
        'mEsSaGe-Id': '<456@example.com>',
        dAtE: 'Wed, 02 Sep 2026 11:00:00 +0000',
      });
      const result = await convertMessage(createTestMessage({ headers }));

      assert.deepStrictEqual(occurrences(result.raw, 'Message-ID'), ['<456@example.com>']);
      assert.deepStrictEqual(occurrences(result.raw, 'Date'), ['Wed, 02 Sep 2026 11:00:00 +0000']);
    });

    it('should still generate defaults when neither is supplied', async () => {
      const headers = new Headers({ 'X-Mailer': 'Test Mailer' });
      const result = await convertMessage(createTestMessage({ headers }));

      const messageIds = occurrences(result.raw, 'Message-ID');
      assert.strictEqual(messageIds.length, 1);
      assert.ok(messageIds[0].endsWith('@example.com>'));

      const dates = occurrences(result.raw, 'Date');
      assert.strictEqual(dates.length, 1);
      assert.ok(!Number.isNaN(new Date(dates[0]).getTime()));
    });

    it('should not encode overriding values as RFC 2047 words', async () => {
      const messageId = `<${'a'.repeat(80)}@example.com>`;
      const headers = new Headers({ 'Message-ID': messageId });
      const result = await convertMessage(createTestMessage({ headers }));

      assert.deepStrictEqual(occurrences(result.raw, 'Message-ID'), [messageId]);
      assert.ok(!result.raw.includes('=?UTF-8?B?'));
    });

    it('should ignore custom headers owned by structured fields', async () => {
      const headers = new Headers({
        From: 'spoofed@example.com',
        To: 'spoofed@example.net',
        Cc: 'spoofed@example.org',
        'Reply-To': 'spoofed@example.io',
        Subject: 'Overridden',
      });
      const result = await convertMessage(createTestMessage({ headers }));

      assert.deepStrictEqual(occurrences(result.raw, 'From'), ['John Doe <john@example.com>']);
      assert.deepStrictEqual(occurrences(result.raw, 'To'), ['Jane Doe <jane@example.com>']);
      assert.deepStrictEqual(occurrences(result.raw, 'Subject'), ['Test Subject']);
      assert.deepStrictEqual(occurrences(result.raw, 'Cc'), []);
      assert.deepStrictEqual(occurrences(result.raw, 'Reply-To'), []);
    });

    it('should ignore custom headers owned by the MIME structure', async () => {
      const headers = new Headers({
        'MIME-Version': '0.9',
        'Content-Type': 'text/plain',
        'Content-Transfer-Encoding': '7bit',
      });
      const result = await convertMessage(createTestMessage({ headers }));

      assert.deepStrictEqual(occurrences(result.raw, 'MIME-Version'), ['1.0']);
      assert.deepStrictEqual(occurrences(result.raw, 'Content-Type'), [
        'text/plain; charset=utf-8',
      ]);
      // Changed in the port: short ASCII goes 7bit.
      assert.deepStrictEqual(occurrences(result.raw, 'Content-Transfer-Encoding'), ['7bit']);
    });

    it('should keep the real Content-Type first in multipart messages', async () => {
      const headers = new Headers({ 'Content-Type': 'text/plain' });
      const message = createTestMessage({
        headers,
        content: { html: '<p>Hi</p>', text: 'Hi' },
      });
      const result = await convertMessage(message);

      const contentTypes = occurrences(result.raw, 'Content-Type');
      assert.strictEqual(contentTypes.length, 1);
      assert.ok(contentTypes[0].startsWith('multipart/mixed; boundary='));
    });

    // `ImmutableHeaders` is structural, so a Message may carry an adapter that
    // is not a platform `Headers` and therefore never rejected CR or LF.
    const headersWith = (name, value, rest = new Headers()) => ({
      get: (key) => (key.toLowerCase() === name.toLowerCase() ? value : rest.get(key)),
      has: (key) => key.toLowerCase() === name.toLowerCase() || rest.has(key),
      getSetCookie: () => rest.getSetCookie(),
      forEach: (callback, thisArg) => rest.forEach(callback, thisArg),
      keys: () => rest.keys(),
      values: () => rest.values(),
      entries: () => rest.entries(),
      [Symbol.iterator]: () => rest.entries(),
    });

    for (const name of ['Date', 'Message-ID']) {
      it(`should reject CR or LF in an overriding ${name}`, async () => {
        const headers = headersWith(name, '<x@example.com>\r\nBcc: victim@example.com');

        await assert.rejects(() => convertMessage(createTestMessage({ headers })), {
          name: 'MailerTypeError',
          code: 'ALX_ERR_INVALID_MESSAGE',
          message: `Header field ${name} must not contain a carriage return or line feed.`,
        });
      });
    }

    it('should not disclose Bcc recipients through a custom header', async () => {
      const headers = new Headers({ Bcc: 'hidden@example.com' });
      const message = createTestMessage({
        headers,
        bccRecipients: [{ address: 'hidden@example.com' }],
      });
      const result = await convertMessage(message);

      assert.deepStrictEqual(occurrences(result.raw, 'Bcc'), []);
      assert.ok(!result.raw.toLowerCase().includes('hidden@example.com'));
      assert.ok(result.envelope.to.includes('hidden@example.com'));
    });

    for (const { priority, expected } of [
      { priority: 'high', expected: ['1', 'High'] },
      { priority: 'low', expected: ['5', 'Low'] },
    ]) {
      it(`should keep ${priority} priority headers authoritative`, async () => {
        const headers = new Headers({
          'X-Priority': '3',
          'X-MSMail-Priority': 'Normal',
        });
        const message = createTestMessage({ headers, priority });
        const result = await convertMessage(message);

        assert.deepStrictEqual(occurrences(result.raw, 'X-Priority'), [expected[0]]);
        assert.deepStrictEqual(occurrences(result.raw, 'X-MSMail-Priority'), [expected[1]]);
      });
    }

    it('should pass custom priority headers through at normal priority', async () => {
      const headers = new Headers({
        'X-Priority': '3',
        'X-MSMail-Priority': 'Normal',
      });
      const message = createTestMessage({ headers, priority: 'normal' });
      const result = await convertMessage(message);

      assert.deepStrictEqual(occurrences(result.raw, 'X-Priority'), ['3']);
      assert.deepStrictEqual(occurrences(result.raw, 'X-MSMail-Priority'), ['Normal']);
    });

    it('should still emit unrelated custom headers', async () => {
      const headers = new Headers({
        'Message-ID': '<789@example.com>',
        Subject: 'Overridden',
        'X-Mailer': 'Test Mailer',
        'In-Reply-To': '<788@example.com>',
      });
      const result = await convertMessage(createTestMessage({ headers }));

      // Changed in the port: a custom field name is written capitalized, as nodemailer writes it.
      assert.ok(result.raw.includes('X-Mailer: Test Mailer'));
      assert.ok(result.raw.includes('In-Reply-To: <788@example.com>'));
    });
  });

  describe('Identity and Threading Fields', () => {
    const headerLines = (raw) => raw.split('\r\n\r\n')[0].split('\r\n');

    // Unfolds continuation lines so a folded value is compared as one string.
    const occurrences = (raw, name) => {
      const values = [];
      let current;
      for (const line of headerLines(raw)) {
        if (/^[ \t]/.test(line)) {
          if (current !== undefined && current !== null) current += ` ${line.trim()}`;
          continue;
        }
        if (current !== undefined && current !== null) values.push(current);
        current = line.toLowerCase().startsWith(`${name.toLowerCase()}:`)
          ? line.slice(line.indexOf(':') + 1).trim()
          : undefined;
      }
      if (current !== undefined && current !== null) values.push(current);
      return values;
    };

    it('should prefer the typed Message-ID over a custom header', async () => {
      const result = await convertMessage(
        createTestMessage({
          messageId: 'typed@example.com',
          headers: new Headers({ 'Message-ID': '<custom@example.com>' }),
        }),
      );

      assert.deepStrictEqual(occurrences(result.raw, 'Message-ID'), ['<typed@example.com>']);
    });

    it('should prefer the typed date over a custom header', async () => {
      const result = await convertMessage(
        createTestMessage({
          date: new Date('2026-09-01T10:00:00Z'),
          headers: new Headers({ Date: 'Thu, 01 Jan 1970 00:00:00 +0000' }),
        }),
      );

      assert.deepStrictEqual(occurrences(result.raw, 'Date'), ['Tue, 01 Sep 2026 10:00:00 +0000']);
    });

    it('should write the typed threading fields', async () => {
      const result = await convertMessage(
        createTestMessage({
          inReplyTo: ['122@example.com'],
          references: ['120@example.com', '121@example.com'],
        }),
      );

      assert.deepStrictEqual(occurrences(result.raw, 'In-Reply-To'), ['<122@example.com>']);
      assert.deepStrictEqual(occurrences(result.raw, 'References'), [
        '<120@example.com> <121@example.com>',
      ]);
    });

    it('should prefer the typed threading fields over custom headers', async () => {
      const result = await convertMessage(
        createTestMessage({
          inReplyTo: ['typed@example.com'],
          references: ['typed@example.com'],
          headers: new Headers({
            'In-Reply-To': '<custom@example.com>',
            References: '<custom@example.com>',
          }),
        }),
      );

      assert.deepStrictEqual(occurrences(result.raw, 'In-Reply-To'), ['<typed@example.com>']);
      assert.deepStrictEqual(occurrences(result.raw, 'References'), ['<typed@example.com>']);
    });

    it('should let an empty list suppress a custom header', async () => {
      const result = await convertMessage(
        createTestMessage({
          inReplyTo: [],
          references: [],
          headers: new Headers({
            'In-Reply-To': '<custom@example.com>',
            References: '<custom@example.com>',
          }),
        }),
      );

      assert.deepStrictEqual(occurrences(result.raw, 'In-Reply-To'), []);
      assert.deepStrictEqual(occurrences(result.raw, 'References'), []);
    });

    it('should let a custom threading header through when unset', async () => {
      const result = await convertMessage(
        createTestMessage({
          headers: new Headers({
            'In-Reply-To': '<custom@example.com>',
            References: '<a@example.com> <b@example.com>',
          }),
        }),
      );

      assert.deepStrictEqual(occurrences(result.raw, 'In-Reply-To'), ['<custom@example.com>']);
      assert.deepStrictEqual(occurrences(result.raw, 'References'), [
        '<a@example.com> <b@example.com>',
      ]);
    });

    it('should omit the threading headers when nothing is supplied', async () => {
      const result = await convertMessage(createTestMessage());

      assert.deepStrictEqual(occurrences(result.raw, 'In-Reply-To'), []);
      assert.deepStrictEqual(occurrences(result.raw, 'References'), []);
    });

    it('should fold a long references chain without losing entries', async () => {
      const references = Array.from({ length: 40 }, (_, index) => `message-${index}@example.com`);
      const result = await convertMessage(createTestMessage({ references }));

      assert.ok(
        headerLines(result.raw).some((line) => line.startsWith(' <')),
        'expected the chain to be folded across lines',
      );
      assert.deepStrictEqual(occurrences(result.raw, 'References'), [
        references.map((id) => `<${id}>`).join(' '),
      ]);
    });

    it('should keep a Unicode identifier verbatim and require SMTPUTF8', async () => {
      const result = await convertMessage(
        createTestMessage({
          messageId: 'ünicode@example.com',
          references: ['참조@example.com'],
        }),
      );

      assert.ok(result.raw.includes('Message-ID: <ünicode@example.com>'));
      assert.ok(result.raw.includes('References: <참조@example.com>'));
      assert.ok(!result.raw.includes('=?UTF-8?B?'));
      assert.ok(result.requiresSmtpUtf8);
    });

    it('should not require SMTPUTF8 for a suppressed Unicode header', async () => {
      const result = await convertMessage(
        createTestMessage({
          references: [],
          headers: new Headers({ References: '<ünicode@example.com>' }),
        }),
      );

      assert.ok(!result.requiresSmtpUtf8);
    });

    it('should reject a message identifier a hand-built message carries', async () => {
      await assert.rejects(
        () => convertMessage(createTestMessage({ messageId: 'not an identifier' })),
        { name: 'MailerTypeError', code: 'ALX_ERR_INVALID_MESSAGE', message: /Invalid message ID/ },
      );
      await assert.rejects(() => convertMessage(createTestMessage({ references: ['a@b>'] })), {
        name: 'MailerTypeError',
        code: 'ALX_ERR_INVALID_MESSAGE',
        message: /Invalid message ID/,
      });
    });

    it('should reject a date a hand-built message carries', async () => {
      await assert.rejects(
        () => convertMessage(createTestMessage({ date: new Date('nonsense') })),
        { name: 'MailerTypeError', code: 'ALX_ERR_INVALID_MESSAGE', message: /Invalid date/ },
      );
    });

    it("should root a generated identifier in the sender's domain", async () => {
      const result = await convertMessage(
        createTestMessage({
          sender: { address: 'john@sub.example.org' },
        }),
      );

      assert.match(occurrences(result.raw, 'Message-ID')[0], /^<[0-9a-f-]+@sub\.example\.org>$/);
    });

    it('should read the domain past a quoted local part', async () => {
      // The at sign inside the quotes is not the separator.
      const result = await convertMessage(
        createTestMessage({
          sender: { address: '"a@b"@example.com' },
        }),
      );

      assert.match(occurrences(result.raw, 'Message-ID')[0], /^<[0-9a-f-]+@example\.com>$/);
    });

    it('should still generate an identifier for an unusual sender domain', async () => {
      // `parseAddress()` accepts the trailing dot of a fully qualified name,
      // which the identifier grammar does not; it must not fail the send.
      const trailingDot = await convertMessage(
        createTestMessage({
          sender: { address: 'john@example.com.' },
        }),
      );

      assert.match(occurrences(trailingDot.raw, 'Message-ID')[0], /^<[0-9a-f-]+@example\.com>$/);

      // Changed after the port: upstream also delivered a sender whose domain
      // carries a port, as `URL` accepts it.  A domain is now held to host-name
      // characters (CLAUDE.md, upstream bugs fixed after the port), so such a
      // sender is no address and never reaches `MAIL FROM`.
      await assert.rejects(
        convertMessage(createTestMessage({ sender: { address: 'john@example.com:8080' } })),
        { name: 'SmtpEnvelopeValidationError' },
      );
    });

    it('should write a year beyond four digits', async () => {
      const date = new Date(0);
      date.setUTCFullYear(10000, 0, 1);
      date.setUTCHours(0, 0, 0, 0);
      const result = await convertMessage(createTestMessage({ date }));

      assert.deepStrictEqual(occurrences(result.raw, 'Date'), ['Sat, 01 Jan 10000 00:00:00 +0000']);
    });
  });

  describe('Message ID Generation', () => {
    it('should generate unique message IDs', async () => {
      const message = createTestMessage();

      const result1 = await convertMessage(message);
      const result2 = await convertMessage(message);

      const messageId1 = result1.raw.match(/Message-ID: <([^>]+)>/)?.[1];
      const messageId2 = result2.raw.match(/Message-ID: <([^>]+)>/)?.[1];

      assert.ok(messageId1);
      assert.ok(messageId2);
      assert.notStrictEqual(messageId1, messageId2);

      // Rooted in the sender's domain, as RFC 5322 §3.6.4 recommends
      assert.ok(messageId1.endsWith('@example.com'));
      assert.ok(messageId2.endsWith('@example.com'));
    });

    it('should generate valid date headers', async () => {
      const message = createTestMessage();
      const result = await convertMessage(message);

      const dateMatch = result.raw.match(/Date: (.+)/);
      assert.ok(dateMatch);

      const dateString = dateMatch[1];
      const parsedDate = new Date(dateString);
      assert.ok(!isNaN(parsedDate.getTime()));

      // RFC 5322 §3.3 asks for a numeric zone, not the obsolete "GMT"
      assert.match(dateString, /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} /);
      assert.ok(dateString.endsWith(' +0000'));

      // Should be recent (within last minute)
      const now = new Date();
      const timeDiff = Math.abs(now.getTime() - parsedDate.getTime());
      assert.ok(timeDiff < 60000); // Less than 1 minute
    });
  });

  describe('Base64 Encoding', () => {
    it('should properly encode binary attachments', async () => {
      // Create a test binary file (ZIP signature + some data)
      const binaryContent = new Uint8Array([
        0x50,
        0x4b,
        0x03,
        0x04, // ZIP signature
        0x14,
        0x00,
        0x00,
        0x00, // Version, flags
        0x08,
        0x00,
        0x00,
        0x00, // Compression method, time
      ]);

      const message = createTestMessage({
        attachments: [
          {
            filename: 'test.zip',
            content: binaryContent,
            contentType: 'application/zip',
            contentId: 'zip-file',
            inline: false,
          },
        ],
      });

      const result = await convertMessage(message);

      // Should contain base64 encoded content
      const expectedBase64 = Buffer.from(binaryContent).toString('base64');
      assert.ok(result.raw.includes(expectedBase64));

      // Should have proper line breaks (76 chars max per line)
      const base64Lines = result.raw
        .split('\r\n')
        .filter((line) => /^[A-Za-z0-9+/]+=*$/.test(line) && line.length > 50);

      if (base64Lines.length > 0) {
        base64Lines.forEach((line) => {
          assert.ok(line.length <= 76, `Base64 line too long: ${line.length} chars`);
        });
      }
    });

    it('should handle large attachments without stack overflow', async () => {
      // Create a large attachment (500KB) to test the fixed encodeBase64 function
      const largeContent = new Uint8Array(500 * 1024); // 500KB
      // Fill with some pattern to make it realistic
      for (let i = 0; i < largeContent.length; i++) {
        largeContent[i] = i % 256;
      }

      const message = createTestMessage({
        attachments: [
          {
            filename: 'large-file.pdf',
            content: largeContent,
            contentType: 'application/pdf',
            contentId: 'large-pdf',
            inline: false,
          },
        ],
      });

      // This should not throw a "Maximum call stack size exceeded" error
      const result = await convertMessage(message);

      // Should contain multipart structure
      assert.ok(result.raw.includes('Content-Type: multipart/mixed'));
      assert.ok(result.raw.includes('Content-Type: application/pdf; name="large-file.pdf"'));
      assert.ok(result.raw.includes('Content-Transfer-Encoding: base64'));

      // Should have proper line breaks in base64 content (76 chars max per line)
      const base64Lines = result.raw
        .split('\r\n')
        .filter((line) => /^[A-Za-z0-9+/]+=*$/.test(line));

      // Large file should result in many base64 lines
      assert.ok(base64Lines.length > 100, 'Should have many base64 lines for large file');

      // Each line should be 76 characters or less (except possibly the last line)
      base64Lines.forEach((line, index) => {
        if (index < base64Lines.length - 1) {
          assert.ok(line.length <= 76, `Base64 line ${index} too long: ${line.length} chars`);
        }
      });
    });
  });

  describe('Edge Cases', () => {
    it('should handle empty content', async () => {
      const message = createTestMessage({
        content: { text: '' },
      });

      const result = await convertMessage(message);

      assert.strictEqual(result.envelope.from, 'john@example.com');
      assert.ok(result.raw.includes('Content-Type: text/plain; charset=utf-8'));
      // Empty content should still result in valid message structure
      assert.ok(result.raw.includes('MIME-Version: 1.0'));
    });

    it('should handle message with no To recipients', async () => {
      const message = createTestMessage({
        recipients: [], // No To recipients
        ccRecipients: [{ address: 'cc@example.com' }],
        bccRecipients: [{ address: 'bcc@example.com' }],
      });

      const result = await convertMessage(message);

      // Envelope should contain all recipients
      assert.deepStrictEqual(result.envelope.to, ['cc@example.com', 'bcc@example.com']);

      // Should have Cc header and empty To header (RFC compliant)
      assert.ok(result.raw.includes('Cc: cc@example.com'));
      assert.ok(result.raw.includes('To: '));
    });

    it('should handle very long lines in content', async () => {
      const longLine = 'A'.repeat(1000);
      const message = createTestMessage({
        content: { text: longLine },
      });

      const result = await convertMessage(message);

      // Should use quoted-printable encoding
      assert.ok(result.raw.includes('Content-Transfer-Encoding: quoted-printable'));

      // Long lines should be broken with soft line breaks (RFC 2045 requirement)
      assert.ok(result.raw.includes('=\r\n'));

      // When soft line breaks are removed, should contain the original long line
      const rawWithoutSoftBreaks = result.raw.replace(/=\r\n/g, '');
      assert.ok(rawWithoutSoftBreaks.includes(longLine));
    });
  });

  describe('Calendar Composition', () => {
    const ics = (...lines) => lines.join('\r\n') + '\r\n';

    const request = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:1@example.com',
      'DTSTAMP:20260901T100000Z',
      'SUMMARY:Lunch',
      'END:VEVENT',
      'END:VCALENDAR',
    );

    /** Reads back the decoded body of the sole text/calendar part. */
    const decodeCalendarPart = (raw) => {
      const marker = raw.indexOf('Content-Type: text/calendar');
      assert.ok(marker >= 0, 'no text/calendar part');
      const bodyStart = raw.indexOf('\r\n\r\n', marker) + 4;
      const bodyEnd = raw.indexOf('\r\n--', bodyStart);
      const payload = raw.slice(bodyStart, bodyEnd < 0 ? undefined : bodyEnd);
      return Buffer.from(payload.replace(/\r\n/g, ''), 'base64').toString('utf8');
    };

    it('should add a text/calendar alternative beside a text body', async () => {
      const message = createTestMessage({
        content: { text: 'Lunch on Wednesday.' },
        calendar: { method: 'REQUEST', content: request },
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('Content-Type: multipart/alternative'));
      assert.ok(result.raw.includes('Content-Type: text/plain; charset=utf-8'));
      assert.ok(result.raw.includes('Content-Type: text/calendar; charset=utf-8; method=REQUEST'));
      assert.equal(decodeCalendarPart(result.raw), request);
    });

    it('should place the calendar after the other alternatives', async () => {
      const message = createTestMessage({
        content: { text: 'Lunch on Wednesday.', html: '<p>Lunch</p>' },
        calendar: { method: 'REQUEST', content: request },
      });

      const result = await convertMessage(message);

      const plain = result.raw.indexOf('Content-Type: text/plain');
      const html = result.raw.indexOf('Content-Type: text/html');
      const calendar = result.raw.indexOf('Content-Type: text/calendar');
      assert.ok(plain >= 0 && html >= 0 && calendar >= 0);
      assert.ok(plain < html, 'text/plain should precede text/html');
      assert.ok(html < calendar, 'text/html should precede text/calendar');
    });

    it('should compose a calendar beside an HTML-only body', async () => {
      const message = createTestMessage({
        content: { html: '<p>Lunch</p>' },
        calendar: { method: 'REQUEST', content: request },
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('Content-Type: multipart/alternative'));
      assert.ok(result.raw.includes('Content-Type: text/html; charset=utf-8'));
      assert.ok(result.raw.includes('Content-Type: text/calendar'));
      assert.ok(!result.raw.includes('Content-Type: text/plain'));
    });

    it('should encode the calendar part as base64', async () => {
      const message = createTestMessage({
        calendar: { method: 'REQUEST', content: request },
      });

      const result = await convertMessage(message);

      const marker = result.raw.indexOf('Content-Type: text/calendar');
      const headerEnd = result.raw.indexOf('\r\n\r\n', marker);
      const partHeaders = result.raw.slice(marker, headerEnd);
      assert.ok(partHeaders.includes('Content-Transfer-Encoding: base64'));
    });

    it('should carry the CANCEL method through to the parameter', async () => {
      const cancel = ics(
        'BEGIN:VCALENDAR',
        'METHOD:CANCEL',
        'BEGIN:VEVENT',
        'UID:1@example.com',
        'STATUS:CANCELLED',
        'END:VEVENT',
        'END:VCALENDAR',
      );
      const message = createTestMessage({
        calendar: { method: 'CANCEL', content: cancel },
      });

      const result = await convertMessage(message);

      assert.ok(result.raw.includes('Content-Type: text/calendar; charset=utf-8; method=CANCEL'));
      assert.equal(decodeCalendarPart(result.raw), cancel);
    });

    it('should carry non-ASCII calendar content byte for byte', async () => {
      const unicode = ics(
        'BEGIN:VCALENDAR',
        'METHOD:REQUEST',
        'BEGIN:VEVENT',
        'UID:1@example.com',
        'SUMMARY:점심 식사 🍜',
        'END:VEVENT',
        'END:VCALENDAR',
      );
      const message = createTestMessage({
        calendar: { method: 'REQUEST', content: unicode },
      });

      const result = await convertMessage(message);

      assert.equal(decodeCalendarPart(result.raw), unicode);
      // Base64 keeps the part ASCII, so no SMTPUTF8 is demanded for the body.
      assert.ok(!result.requiresSmtpUtf8);
    });

    it('should keep the calendar inside the alternative when attached files exist', async () => {
      const message = createTestMessage({
        content: { text: 'Lunch on Wednesday.' },
        calendar: { method: 'REQUEST', content: request },
        attachments: [
          {
            inline: false,
            filename: 'agenda.txt',
            content: new TextEncoder().encode('agenda'),
            contentType: 'text/plain',
            contentId: '',
          },
        ],
      });

      const result = await convertMessage(message);

      const alternative = result.raw.indexOf('Content-Type: multipart/alternative');
      const calendar = result.raw.indexOf('Content-Type: text/calendar');
      const agenda = result.raw.indexOf('agenda.txt');
      assert.ok(alternative >= 0 && calendar >= 0 && agenda >= 0);
      assert.ok(alternative < calendar, 'calendar belongs to the alternative');
      assert.ok(calendar < agenda, 'the alternative precedes the attachments');
      assert.equal(decodeCalendarPart(result.raw), request);
    });

    it('should reject malformed calendar property syntax', async () => {
      const message = createTestMessage({
        calendar: {
          method: 'REQUEST',
          content: 'BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nSUMMARY;BROKEN:Lunch\r\nEND:VCALENDAR\r\n',
        },
      });
      await assert.rejects(() => convertMessage(message), TypeError);
    });

    it('should reject calendar content that never passed createMessage()', async () => {
      const message = createTestMessage({
        calendar: {
          method: 'REQUEST',
          content: 'BEGIN:VCALENDAR\r\nMETHOD:X"\r\nEND:VCALENDAR\r\n',
        },
      });

      await assert.rejects(() => convertMessage(message), {
        name: 'MailerTypeError',
        code: 'ALX_ERR_INVALID_MESSAGE',
      });
    });

    it('should not fold a long calendar Content-Type', async () => {
      const message = createTestMessage({
        calendar: {
          method: 'DECLINECOUNTER',
          content: ics('BEGIN:VCALENDAR', 'METHOD:DECLINECOUNTER', 'END:VCALENDAR'),
        },
      });

      const result = await convertMessage(message);

      assert.ok(
        result.raw.includes('Content-Type: text/calendar; charset=utf-8; method=DECLINECOUNTER'),
      );
    });
  });
});
