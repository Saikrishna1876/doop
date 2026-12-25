/** A canvas was changing too fast for what was asked of it. Nothing was done, and the same request will do in a
 *  moment: over HTTP a 503 with `Retry-After` (server/middleware/errors.ts), to an agent the message. */
export class RetryLaterError extends Error {}
