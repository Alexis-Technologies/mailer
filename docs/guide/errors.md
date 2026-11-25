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

## Codes

`tests/unit/error-codes.test.js` keeps this table, the union `ErrorCode` of `index.d.ts` and the
codes `src/` throws equal.

<!-- error-codes:start -->

| Code | Class | Thrown when |
| --- | --- | --- |
| `ALX_ERR_INVALID_CONFIG` | `MailerTypeError`, `MailerRangeError` | an option is missing, of the wrong type or out of its range: of a transport, a decorator, a queue, a store, a driver, a renderer or a verifier, or of a call (`defaultCountry`); or a function given as an option returned what it may not (`generateId`, a token provider) |
| `ALX_ERR_INVALID_ARGUMENT` | `MailerTypeError` | an argument of a call that is neither an option nor a message is invalid: a template name, a context that is not JSON, the handler of `consume()`, the data of a job |
| `ALX_ERR_INVALID_MESSAGE` | `MailerTypeError` | a message or a field of one: an address, a header, an attachment or its content, a calendar part, a Message-ID, a message of a channel |
| `ALX_ERR_UNSUPPORTED` | `MailerRangeError` | a transport cannot send the message as it is, as its provider cannot express a field; a send reports it in a receipt (`unsupported`), and `./pool` fails over |
| `ALX_ERR_LIMIT_EXCEEDED` | `MailerRangeError` | a size, a count or a depth over its limit: a response body, a reply of an SMTP server, a job, a full memory queue, the includes of a template, a data URI, a stream, a file |
| `ALX_ERR_NOT_ALLOWED` | `MailerRangeError`, `MailerTypeError` | a URL, a path or a name the options do not allow: an attachment URL that is not `http:` or `https:` (a `MailerTypeError`), one to a private address or a redirect to `http:`, a path outside `root`, a template that leads out of its directory |

<!-- error-codes:end -->

## Other errors and codes

- The errors of a protocol or a provider keep their own classes: `RawMessageValidationError` and
  the SMTP errors of `./smtp`, `ProviderApiError` and its subclasses, `JmapApiError`; the code of
  an SMTP reply is its number.
- `QueueError` (`./queue`) and the errors of `./templates` have codes of their own, listed in
  [the queue](/guide/queue#codes) and [templates by name](/messages/templates#errors); a
  `WebhookVerificationError` (`./webhooks`) has a `reason` and the `status` to answer with.
- The `category` and `code` of a receipt's errors say why a send failed, for routing and
  retries; they are not thrown.
