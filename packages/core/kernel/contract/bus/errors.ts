/**
 * Errors on the bus are VALUES: a fixed code and a fixed sentence, never a throw across the wire and never a lower
 * layer's text (a path, a stack, a secret). A handler's own refusal carries its own word and sentence (`refused`).
 */

/** Every code the bus itself answers with, and the one sentence each carries. */
export const BUS_ERROR_SENTENCES = {
  /** Same request id, another body: the first one stands. */
  conflict: 'This request id was already used for a different request; the first one stands.',
  /** More requests in flight than the limit: answered at once, never queued. */
  busy: 'Too many requests are in flight from this caller; try again shortly.',
  /** A fenced act named a launch that is no longer current: the target was relaunched, moved or is gone. */
  'stale-fence': 'What this was meant for was restarted or moved since; look again before acting.',
  /** A fenced method arrived without its fence (the types refuse it; the wire is checked too). */
  unfenced: 'This act changes a running process and must name the launch it is meant for.',
  'too-large': 'The message is larger than the bus allows.',
  timeout: 'The request ran past its deadline.',
  cancelled: 'The request was cancelled before it finished.',
  'unknown-method': 'The process does not offer this method.',
  'not-granted': 'The process was not granted this.',
  /** The peer ended (crash, drain, park) before it answered: send the SAME id again; a ledgered method never runs twice. */
  closed: 'The process ended before it answered; send the same request again.',
  /** The host spent this process's crash budget and will not start it again until the owner does. */
  parked: 'The process crashed too often and rests now; it is tried again by itself in a few minutes.',
  refused: 'The process refused the request.',
  failed: 'The process failed to answer the request.',
} as const;

export type BusErrorCode = keyof typeof BUS_ERROR_SENTENCES;

/** A bus error. `reason` is a handler's own fixed word, present only on `refused` (`{ code: 'refused', reason: 'stale' }`). */
export type BusError =
  | { readonly code: Exclude<BusErrorCode, 'refused'>; readonly sentence: string }
  | { readonly code: 'refused'; readonly reason: string; readonly sentence: string };

/** What every answer is: the value, or an error value. */
export type BusResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: BusError };
