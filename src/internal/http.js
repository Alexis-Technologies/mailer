// Not ported: the retry loop that the HTTP providers carried as
// copies.  A provider keeps what is its own (the request, its errors, what it
// retries and how long it waits) and passes it in.

const { combineSignals } = require('../core/abort-signal.js');
const { isCertificateFailure } = require('../core/receipt.js');
const { markDeliveryUnknown } = require('./delivery-unknown.js');
const { isUnsentRequestError, markUnsent } = require('./unsent.js');
const { abortReason, isAbortError, sleep, timerMs } = require('./sleep.js');
const { redactRecipients } = require('./redact-addresses.js');
const { callListener } = require('./callback.js');
const { createLog } = require('./log.js');
const { channels, publish } = require('./diagnostics.js');

/**
 * The delay before retry `attempt` (from 0): one second, doubled each time.
 *
 * @param attempt The attempt that failed, from 0.
 * @returns The delay in milliseconds.
 * @internal
 */
const exponentialDelayMs = (attempt) => 1000 * 2 ** attempt;

/**
 * The exponential delay capped at ten seconds, then spread over its upper half
 * so that clients that failed together do not retry together.
 *
 * @param attempt The attempt that failed, from 0.
 * @returns The delay in milliseconds.
 * @internal
 */
const jitteredDelayMs = (attempt) => {
  const baseMs = Math.min(exponentialDelayMs(attempt), 10_000);
  return Math.round(baseMs / 2 + Math.random() * (baseMs / 2));
};

/**
 * Whether a response status may succeed when the request is sent again: a
 * request timeout (408), too many requests (429) or a server error (5xx).
 *
 * @param statusCode The HTTP status of the response.
 * @returns `true` when a retry may succeed.
 * @internal
 */
const isRetryableStatus = (statusCode) =>
  statusCode === 408 || statusCode === 429 || statusCode >= 500;

// A failure without a status (the network, a timeout) may pass on a retry;
// one with a status, only as isRetryableStatus() says.
const isRetryableFailure = (error) =>
  error.statusCode === undefined || isRetryableStatus(error.statusCode);

// The longest Retry-After a send waits for between two attempts; beyond it the
// failure is thrown with its delay, for the caller or a queue to schedule.
const MAX_RETRY_AFTER_WAIT_MS = 30_000;
// A number of 7 to 15 digits with no + before it, which this layer, knowing no
// message, cannot tell from the recipient a provider wrote so (a number of an
// SMS without its +, a chat id of Telegram): redacted in the log of a retry.
const BARE_NUMBER = /(?<![\d+])\d{7,15}(?!\d)/g;
// The log of a request made without one: a listener that throws is a process
// warning.
const NO_LOG = createLog(undefined, {});

// `onRetry` hears a retry and decides nothing: what it throws is told, and the
// retry goes on.
const tellRetry = (request, event) =>
  callListener(request.log ?? NO_LOG, 'The onRetry of a send', 'MAILER_RETRY_LISTENER_FAILED', () =>
    request.onRetry?.(event),
  );

// The deadline of one attempt, combined with the caller's signal.  A timeout
// of 0 or Infinity sets none: setTimeout() would fire at once for either.
const startDeadline = (timeoutMs, signal) => {
  const controller = new AbortController();
  const timer =
    timeoutMs > 0 && Number.isFinite(timeoutMs)
      ? setTimeout(() => controller.abort(), timerMs(timeoutMs))
      : undefined;
  const combined = combineSignals(controller.signal, signal);
  return {
    signal: combined.signal,
    startedMs: performance.now(),
    get isExpired() {
      return controller.signal.aborted;
    },
    stop() {
      clearTimeout(timer);
      combined.cleanup();
    },
  };
};

/**
 * Sends a request with a deadline per attempt, retrying what the provider
 * says to retry.
 *
 * A failure that leaves it unknown whether the provider took the request is
 * ambiguous: a failure after a 2xx, a gateway timeout (504), an answer of a
 * status the provider gives after it may have sent (`isAmbiguousStatus`), and
 * a failure without any response, unless its causes show that the connection
 * was never made.  Sending the request again after one could deliver the message twice,
 * so an ambiguous failure is thrown at once, marked as of unknown delivery.
 * A request with an idempotency key (`hasIdempotencyKey`), which the provider
 * deduplicates, is retried after one instead, and its last failure is marked
 * if any attempt was ambiguous.  A read (`isIdempotent`) is retried with no
 * marking at all.
 *
 * @param request What the provider passes in:
 * - `send(signal, attempt)`: one fetch, with the signal of the attempt;
 * - `read(response, attempt)`: the result of a 2xx response, or of one
 *   `accepts(status)` takes (a check that reads a refusal), which is not
 *   taken for a delivery: what `read` throws for it is retried by its status;
 * - `reject(response, attempt)`: the error of any other response;
 * - `retries`, `timeoutMs`, `signal`;
 * - `isRetryable(error)`: by default, a failure without a status or with a
 *   retryable one (`isRetryableStatus`), from the `statusCode` that every
 *   provider error carries;
 * - `retryDelayMs(attempt, error)`: by default `jitteredDelayMs`;
 * - `createTimeoutError(error)`: the error of an expired deadline, by default
 *   the `AbortError` itself;
 * - `finalError(error, attempts)`: the error thrown once retries are spent,
 *   by default the last failure;
 * - optional `isAmbiguousStatus(status)`, a status after which the provider
 *   may have taken the request, as a 504 (a 5xx of Telegram, whose API answers
 *   it once the message may have gone);
 * - optional `wrapAccepted(error, attempts)`, `isAnswer(error)` (an error that
 *   is the provider's own answer in a 2xx, such as a refusal in its body,
 *   thrown as it is rather than as of unknown delivery), `hasIdempotencyKey`,
 *   `isIdempotent`, `sleep`, `onRetry(event)`, the `onRetry` of the caller's
 *   `TransportOptions`, told of each retry before its wait, and `log`, the
 *   log of the transport, which hears the retry at `debug`.
 * The deadline of an attempt lasts until its response is read, body
 * included, so a body that never ends cannot hold a send.  Between attempts
 * it waits at least the failure's `retryAfterMilliseconds`, the server's
 * `Retry-After`, and does not retry when that is longer than 30 seconds.
 * @returns What `read` returns.
 * @internal
 */
// Why an ambiguous attempt left the delivery unknown: a 2xx that could not be
// read; a status after which the provider may have taken it, a 5xx, or a 4xx
// by which it says it took the same message before; no answer before the
// deadline; or a connection lost after the request went.
const ambiguousReasonOf = (isAccepted, hasResponse, failure, isExpired) => {
  if (isAccepted) return 'unreadable-answer';
  if (hasResponse) return failure.statusCode >= 500 ? 'server-error' : 'duplicate';
  return isExpired ? 'timeout' : 'lost-answer';
};

// An attempt of a request of a provider, on its diagnostics channel: the
// provider, the method and the host, never the path, which may hold a token.
const publishRequest = (diagnostic, attempt, statusCode, deadline) => {
  if (diagnostic === undefined) return;
  publish(channels.httpRequest, () => {
    let outcome = 'failed';
    if (statusCode !== 0) outcome = 'answered';
    else if (deadline.isExpired) outcome = 'timeout';
    return {
      provider: diagnostic.provider,
      method: diagnostic.method,
      host: new URL(diagnostic.url).host,
      attempt: attempt + 1,
      statusCode: statusCode === 0 ? undefined : statusCode,
      outcome,
      durationMs: performance.now() - deadline.startedMs,
    };
  });
};

const requestWithRetry = async (request) => {
  const signal = request.signal;
  const wait = request.sleep ?? sleep;
  const isRead = request.isIdempotent === true;
  const hasKey = request.hasIdempotencyKey === true;
  let wasAmbiguous = false;
  // Why the last ambiguous attempt left the delivery unknown.
  let ambiguousReason = '';
  // The last failure, marked when an attempt left the delivery unknown.
  const settle = (error) =>
    wasAmbiguous && !isRead ? markDeliveryUnknown(error, ambiguousReason) : error;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const deadline = startDeadline(request.timeoutMs, signal);
    let isAccepted = false;
    // The status of the answer, 0 while there is none.
    let statusCode = 0;
    let failure = undefined;
    try {
      const response = await request.send(deadline.signal, attempt);
      isAccepted = response.ok;
      statusCode = response.status;
      if (response.ok || request.accepts?.(response.status) === true) {
        return await request.read(response, attempt);
      }
      failure = await request.reject(response, attempt);
    } catch (error) {
      const isTimeout = deadline.isExpired && !signal?.aborted && isAbortError(error);
      failure = isTimeout ? (request.createTimeoutError?.(error) ?? error) : error;
      // A deadline met before the request went, as it waited for its token,
      // leaves it unsent, though the error of the timeout replaces its own.
      if (failure !== error && isUnsentRequestError(error)) markUnsent(failure);
    } finally {
      deadline.stop();
      publishRequest(request.diagnostic, attempt, statusCode, deadline);
    }
    const hasResponse = statusCode !== 0;
    if (!(failure instanceof Error)) failure = new Error(String(failure));

    if (signal?.aborted) throw abortReason(signal);
    if (isAccepted && request.isAnswer?.(failure) === true) throw settle(failure);
    const isAmbiguous =
      isAccepted ||
      (hasResponse
        ? failure.statusCode === 504 || request.isAmbiguousStatus?.(failure.statusCode) === true
        : !isUnsentRequestError(failure));
    if (isAmbiguous && !isRead) {
      wasAmbiguous = true;
      ambiguousReason = ambiguousReasonOf(isAccepted, hasResponse, failure, deadline.isExpired);
      if (!hasKey) {
        const wrapped = isAccepted ? request.wrapAccepted?.(failure, attempt + 1) : undefined;
        throw markDeliveryUnknown(
          wrapped ?? request.finalError?.(failure, attempt + 1) ?? failure,
          ambiguousReason,
        );
      }
    }
    // A certificate refused in the handshake refuses every attempt alike.
    if (isCertificateFailure(failure)) {
      throw settle(request.finalError?.(failure, attempt + 1) ?? failure);
    }
    const isRetryable = isAccepted || (request.isRetryable ?? isRetryableFailure)(failure);
    if (!isRetryable) throw settle(failure);
    const retryAfterMs = Number.isFinite(failure.retryAfterMilliseconds)
      ? failure.retryAfterMilliseconds
      : 0;
    if (attempt >= request.retries || retryAfterMs > MAX_RETRY_AFTER_WAIT_MS) {
      throw settle(request.finalError?.(failure, attempt + 1) ?? failure);
    }
    const waitMs = Math.max(
      (request.retryDelayMs ?? jitteredDelayMs)(attempt, failure),
      retryAfterMs,
    );
    request.log?.write(
      'debug',
      () => ({
        attempt: attempt + 1,
        delayMilliseconds: waitMs,
        statusCode: failure.statusCode,
        error: redactRecipients(failure.message).replace(BARE_NUMBER, '[REDACTED]'),
      }),
      'Retrying request',
    );
    tellRetry(request, { attempt: attempt + 1, delayMilliseconds: waitMs, error: failure });
    await wait(waitMs, signal);
  }
};

module.exports = {
  abortReason,
  exponentialDelayMs,
  isAbortError,
  isRetryableFailure,
  isRetryableStatus,
  jitteredDelayMs,
  requestWithRetry,
  sleep,
};
