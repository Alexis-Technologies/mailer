// Not ported: the requests of the JSON API of AlphaSMS
// (https://docs.alphasms.ua/ru/api/json/), written from its documentation:
// the key in the `auth` of the body, and an answer of 200 whose `success`,
// then that of its item, says whether the message went, an error told by
// its words alone, as the API gives no codes.

const { createApiClient } = require('../internal/api-client.js');

// The words of an error, and what they say.
const ERRORS = [
  [/access denied/i, 'auth'],
  [/alpha-?name|signature|sender/i, 'configuration'],
  [/money|balance/i, 'configuration'],
  // Operator not supported: no route of the account to the number.
  [/operator/i, 'configuration'],
  [/phone|number/i, 'invalid-recipient'],
];

// The category of an error of AlphaSMS by its words, `rejected` for one
// they do not tell.
const classifyError = (error) => {
  const text = typeof error === 'string' ? error : '';
  for (const entry of ERRORS) {
    if (entry[0].test(text)) {
      return { category: entry[1], retryable: false, code: 'alphasms.error' };
    }
  }
  return { category: 'rejected', retryable: false, code: 'alphasms.error' };
};

// The client of the JSON API.
const createAlphaSmsClient = (config) => {
  const client = createApiClient(config, {
    id: 'alphasms',
    label: 'AlphaSMS',
    // The key goes in the body of each request.
    authorize: () => {},
    messageOf: (json) => (typeof json?.error === 'string' ? json.error : undefined),
    // A 500 or a 502 may come once the SMS was taken, which no key dedupes
    // (C44): of unknown delivery; a 503 took nothing and is sent again.
    isAmbiguousStatus: (status) => status === 500 || status === 502,
  });
  const url = `${config.baseUrl}/api/json.php`;
  return {
    ...client,
    url,
    send: (item, options) =>
      client.request({
        url,
        body: { auth: config.apiKey, data: [item] },
        signal: options?.signal,
        onRetry: options?.onRetry,
      }),
  };
};

module.exports = { classifyError, createAlphaSmsClient };
