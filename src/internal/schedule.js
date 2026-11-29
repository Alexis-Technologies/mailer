// Not ported: the refusal of a message a transport would have to send at once
// although it asks for later.  unemail refuses an option its driver does not
// take rather than dropping it (src/core/define.ts); a message scheduled for
// tomorrow and sent now is the worse of the two failures.

const { RefusalError } = require('./refusal.js');

// The reason a transport gives for a message it cannot schedule.  Its receipt
// is a non-retryable `unsupported` failure, so `./retry` does not retry it and
// `./pool` fails over to a transport that can schedule.
const schedulingRefusal = (provider) =>
  `Unsupported scheduledAt: ${provider} cannot schedule a message, so it is refused rather than sent at once.`;

// Refuses a message that asks for a later delivery its transport cannot
// schedule, before anything is sent.
const refuseScheduledAt = (message, provider) => {
  if (message.scheduledAt !== undefined && message.scheduledAt !== null) {
    throw new RefusalError(schedulingRefusal(provider));
  }
};

module.exports = { schedulingRefusal, refuseScheduledAt };
