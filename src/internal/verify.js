// Not ported: `verify()` of an HTTP provider, one authenticated read of its
// API, retried as a read is and never taken for a delivery.

const { readText } = require('./body.js');
const { requestWithRetry } = require('./http.js');
const { ProviderApiError } = require('./api-client.js');

const MAX_DETAIL = 200;
// The refusals a check reads in a 2xx: an answer of the provider, given once,
// which a retry would only ask again.
const ANSWERS = new WeakSet();

const detailOf = (text) => {
  const trimmed = text.trim();
  return trimmed.length > MAX_DETAIL ? `${trimmed.slice(0, MAX_DETAIL)}…` : trimmed;
};

const failureOf = (provider, status, text) => {
  const detail = detailOf(text);
  const reason =
    status === 401 ? 'refused the credentials' : `answered the check with HTTP ${status}`;
  return new ProviderApiError(`${provider} ${reason}${detail === '' ? '.' : `: ${detail}`}`, {
    provider,
    statusCode: status,
  });
};

// The refusal a check reads in a 2xx: the provider's answer, its code that of
// a receipt (`turbosms.301`), never the `code` of the error.
const refusedCheck = (provider, message, options = {}) =>
  new ProviderApiError(message, {
    provider,
    statusCode: options.statusCode,
    receiptCode: options.receiptCode,
    category: 'auth',
    retryable: false,
  });

// Verifies the credentials of an HTTP provider with one read of its API.  A
// 2xx verifies them; so does a 403 with `acceptForbidden`, for a provider
// whose keys that may only send are refused that read with it; a 401, or
// any other status, fails, unless `check` takes it.
const verifyByRequest = (request) =>
  requestWithRetry({
    log: request.log,
    signal: request.signal,
    retries: request.retries,
    timeoutMs: request.timeoutMs,
    isIdempotent: true,
    send: request.send,
    // Every answer is read, as the check reads the body of a refusal; one it
    // does not take fails with its status, retried as that says.
    accepts: () => true,
    isAnswer: (error) => ANSWERS.has(error),
    read: async (response) => {
      const { status } = response;
      const body = await readText(response);
      if (status >= 200 && status <= 299) {
        try {
          request.check?.(status, body);
        } catch (error) {
          if (error !== null && typeof error === 'object') ANSWERS.add(error);
          throw error;
        }
        return;
      }
      if (status === 403 && request.acceptForbidden === true) return;
      if (request.check?.(status, body) === true) return;
      throw failureOf(request.provider, status, body);
    },
  });

// Verifies the credentials of a transport with one authenticated read of
// `url`, a GET by default.
const verifyByGet = async (transport, label, url, options, request = {}) => {
  options?.signal?.throwIfAborted();
  const init = request.init ?? { method: 'GET', headers: { Accept: 'application/json' } };
  return verifyByRequest({
    provider: label,
    send: (signal) => transport.httpClient.fetchWithAuth(url, init, signal),
    check: request.check,
    acceptForbidden: request.acceptForbidden,
    retries: transport.config.retries,
    timeoutMs: transport.config.timeout,
    signal: options?.signal,
    log: transport.httpClient.log,
  });
};

module.exports = { refusedCheck, verifyByRequest, verifyByGet };
