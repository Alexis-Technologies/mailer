# Errors

A send that fails does not throw: its [receipt](/transports/custom) says so, with a category, a
code of the provider or of the transport, and whether a retry may pass. What throws is input
that mailer refuses before it sends anything: an option of a transport, a decorator, a queue or a
renderer, an argument of a call, or a message. Those errors have a class of their own and a
`code` that starts with `ALX_ERR_`, the prefix of the Alexis libraries.

```js
const { createMessage } = require('@alexify/mailer');

try {
  createMessage({ from: 'not an address', to: 'ada@example.com', subject: 'Hi', content: { text: '…' } });
} catch (error) {
  if (error.code === 'ALX_ERR_INVALID_MESSAGE') {
    // the caller's input: answer 400, or ask for another address
  }
  throw error;
}
```

## The classes

- **`MailerTypeError`** extends `TypeError`: an option, an argument or a message of the wrong
  type or shape.
- **`MailerRangeError`** extends `RangeError`: a value out of its range, a size over its limit,
  a message a transport cannot send as it is, or a URL or a path the options do not allow.

Both are exported by the root entry. Each replaces a plain `TypeError` or `RangeError` of 1.x,
of the same built-in, so a check with `instanceof TypeError` or `instanceof RangeError` holds as
before; `name` is the name of the class, and `code` tells what failed.

## Constructing an error

Every error class of mailer takes `(message, options = {})`, as `Error` does: `options` holds
the `cause`, which is set only when given, and the fields of the class. For `MailerTypeError`
and `MailerRangeError` that is the `code`, `ALX_ERR_INVALID_ARGUMENT` unless given; for the
others, the fields they carry. A custom transport that refuses its options throws them the
same way:

```js
const { MailerTypeError } = require('@alexify/mailer');

throw new MailerTypeError('apiKey must be a string.', { code: 'ALX_ERR_INVALID_CONFIG' });
```

A test that fakes an error of a provider, of SMTP or of the queue builds it so:

```js
const { SendGridApiError } = require('@alexify/mailer/sendgrid');
const { SmtpResponseError } = require('@alexify/mailer/smtp');
const { QueueError } = require('@alexify/mailer/queue');

new SendGridApiError('Bad request', { statusCode: 400, attempts: 1 });
new SmtpResponseError('MAIL FROM failed', { code: 550, command: 'MAIL FROM', response: 'Denied' });
new QueueError('Invalid job: no data.', { code: 'queue.invalid_job' });
```

Each subpath declares the type of the options of its classes (`MailerErrorOptions`,
`SendGridApiErrorOptions`, `SmtpResponseErrorOptions`, `QueueErrorOptions`…). A class with a
message of its own, such as `SmtpDsnUnsupportedError`, takes an optional one.

## Codes

`tests/unit/error-codes.test.js` keeps this table, the unions of codes of the declarations
(`ErrorCode` of the root, `QueueErrorCode` of `./queue`, the `code` of the template errors) and
the codes `src/` throws equal.

<!-- error-codes:start -->

| Code | Class | Thrown when |
| --- | --- | --- |
| `ALX_ERR_INVALID_CONFIG` | `MailerTypeError`, `MailerRangeError` | an option is missing, of the wrong type or out of its range: of a transport, a decorator, a queue, a store, a driver, a renderer or a verifier, or of a call (`defaultCountry`); or a function given as an option returned what it may not (`generateId`, a token provider) |
| `ALX_ERR_INVALID_ARGUMENT` | `MailerTypeError` | an argument of a call that is neither an option nor a message is invalid: a template name, a context that is not JSON, the handler of `consume()`, the data of a job |
| `ALX_ERR_INVALID_MESSAGE` | `MailerTypeError` | a message or a field of one: an address, a header, an attachment or its content, a calendar part, a Message-ID, a message of a channel |
| `ALX_ERR_UNSUPPORTED` | `MailerRangeError` | a transport cannot send the message as it is, as its provider cannot express a field; a send reports it in a receipt (`unsupported`), and `./pool` fails over |
| `ALX_ERR_LIMIT_EXCEEDED` | `MailerRangeError` | a size, a count or a depth over its limit: a response body, a reply of an SMTP server, a job, a full memory queue, the includes of a template, a data URI, a stream, a file |
| `ALX_ERR_NOT_ALLOWED` | `MailerRangeError`, `MailerTypeError` | a URL, a path or a name the options do not allow: an attachment URL that is not `http:` or `https:` (a `MailerTypeError`), one to a private address or a redirect to `http:`, a path outside `root`, a template that leads out of its directory |
| `ALX_ERR_QUEUE_KEY_REUSED` | `QueueError` (`./queue`) | a key enqueued before for another message; `jobIds` names the jobs (was `queue.key_reused`) |
| `ALX_ERR_TEMPLATE_NOT_FOUND` | `TemplateNotFoundError` (`./templates`) | no template, include, partial or layout of the name; `tried` lists the names looked up (was `MAILER_TEMPLATE_NOT_FOUND`) |
| `ALX_ERR_TEMPLATE_RENDER` | `TemplateRenderError` (`./templates`) | the engine failed: a syntax error, a helper that threw, MJML under `strict` (was `MAILER_TEMPLATE_RENDER`) |
| `ALX_ERR_TEMPLATE_LOAD` | `TemplateLoadError` (`./templates`) | the loader failed, retryable unless its error is a bug (was `MAILER_TEMPLATE_LOAD`) |

<!-- error-codes:end -->

## Other errors and codes

- The errors of a protocol or a provider keep their own classes: `RawMessageValidationError` and
  the SMTP errors of `./smtp`, `ProviderApiError` and its subclasses, `JmapApiError`; the code of
  an SMTP reply is its number.
- The other codes of a `QueueError` (`queue.invalid_job`, `queue.unsupported_version`,
  `queue.hash_mismatch`, `queue.signature_invalid`, `queue.codec_missing`, `queue.codec_failed`)
  are thrown by `parseJob` and are the codes of a job's failure too, which a store and the audit
  keep: they keep their format until 3.0 (see [the queue](/guide/queue#codes)). A
  `WebhookVerificationError` (`./webhooks`) has a `reason` and the `statusCode` to answer with.
- Codes that are data, not thrown, keep their format: the `category` and `code` of a receipt's
  errors, which say why a send failed (the provider's own codes among them), the codes of a job's
  outcome and of its audit events, which stores keep, and the codes of process warnings and log
  records (`MAILER_*`), which tell and throw nothing.
