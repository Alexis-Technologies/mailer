// Not ported: marks the failures after which a message may have
// been accepted, so that a transport reports them as of unknown delivery
// rather than as retryable, whatever class of error carries them.

// Each marked failure with why its delivery is unknown, when it is told.
const unknownDeliveries = new WeakMap();

// Marks a failure that came after the provider took the request, such as an
// unreadable body of a 2xx response.
const markDeliveryUnknown = (error, reason) => {
  // A failure marked again keeps the reason it was first marked with.
  if (!unknownDeliveries.has(error) || unknownDeliveries.get(error) === undefined) {
    unknownDeliveries.set(error, reason);
  }
  return error;
};

// Whether a failure was marked by markDeliveryUnknown.
const isDeliveryUnknown = (error) =>
  typeof error === 'object' && error !== null && unknownDeliveries.has(error);

// Why a failure marked by markDeliveryUnknown left its delivery
// unknown, when it was told.
const deliveryUnknownReasonOf = (error) =>
  typeof error === 'object' && error !== null ? unknownDeliveries.get(error) : undefined;

module.exports = { markDeliveryUnknown, isDeliveryUnknown, deliveryUnknownReasonOf };
