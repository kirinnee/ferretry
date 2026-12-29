/**
 * What voice mode says and does when the machine's stream ends. Pure: no clock, no browser, no IO.
 *
 * VOICE MODE LISTENS ON THE MACHINE ONLY. A stream that ends is never handed to this phone's own speech: it is reopened under the
 * same session ({@link shouldReconnect}), and the person reads "Reconnecting…" until it is back or until
 * {@link RECONNECT_ATTEMPTS} tries have failed (then a notice with Retry).
 */

/**
 * Close codes after which a reopen would only be refused again: the person or the owner said no (4401, 4403), or there is not enough memory
 * for voice (4413), and then the person decides when to try again.
 */
const REFUSED_CODES: ReadonlySet<number> = new Set([4401, 4403, 4413]);
/** The same said before the stream opened, as an HTTP status: locked for this device, or not permitted. */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([401, 403]);

/**
 * The waits before each reopen: 77.5 s in all, so a call outlives the 60 s a connection limit can last (the machine's and the
 * hosted relay's both count over a minute), and six tries at most in any minute, so the call does not fill that limit itself.
 */
const RECONNECT_WAITS_MS = [500, 2_000, 5_000, 10_000, 15_000, 20_000, 25_000] as const;

/** How many times in a row a lost stream is reopened before voice mode stops and offers Retry. A stream that reaches its first snapshot starts the count over. */
export const RECONNECT_ATTEMPTS = RECONNECT_WAITS_MS.length;

/** The wait before reopen number `attempt` (1-based). */
export const reconnectDelayMs = (attempt: number): number =>
  RECONNECT_WAITS_MS[Math.min(RECONNECT_ATTEMPTS, Math.max(1, attempt)) - 1] ?? 0;

/** What the Talk button says while a lost stream is being reopened. */
export const RECONNECTING_SENTENCE = 'Reconnecting…';

/**
 * Whether a voice stream that ended should be reopened. A normal end (the person pressed End) is not, and neither is a refusal
 * of permission (4401: voice narrowed for this device, 4403: the fleet permission is missing, or a 401 or 403 before it opened) or for
 * memory (4413): the machine would refuse again.
 * Everything else is a machine that could not keep serving voice mode, which a fresh stream under the same session may fix.
 */
export function shouldReconnect(ended: { readonly code: number | undefined; readonly status?: number }): boolean {
  if (ended.code === 1000 || (ended.status !== undefined && REFUSED_STATUSES.has(ended.status))) return false;
  return ended.code === undefined || !REFUSED_CODES.has(ended.code);
}

/** What the phone says when the stream closed with a turn open and no outcome: the machine may have kept it (offered back as "Not sent") or not. */
export const RESTART_SENTENCE =
  'The connection dropped — that turn may not have been sent. If it is offered back as "Not sent", tap Send; if not, say it again.';

/**
 * Whether a stream that ended LOST a turn: one was open (heard or being finished: `turnInFlight` of the last snapshot) and the
 * close was not the person's End, a refusal, or a close the machine explained itself (a sentence of its own already says what
 * happened) or one of the stream's own coded closes (a silent phone, a busy or overloaded machine: each has its sentence). That
 * leaves the abrupt ones: a socket that dropped with no code, a going-away or a restart (1001, 1006, 1012).
 */
export function lostATurn(
  ended: { readonly code: number | undefined; readonly sentence?: string | undefined },
  inFlight: boolean,
): boolean {
  if (!inFlight || !shouldReconnect(ended)) return false;
  // The silent page and the too-fast audio have their own sentence here, whatever the machine said in the close.
  if (ended.code !== undefined && DROPPED_CODES.has(ended.code)) return true;
  if (ended.sentence !== undefined && ended.sentence !== '') return false;
  return ended.code === undefined || ended.code < 4000;
}

/** The close codes of a page that went silent (4408) or sent audio faster than real time (1008): the stream is reopened and the open turn is gone. */
const DROPPED_CODES: ReadonlySet<number> = new Set([4408, 1008]);

/** What the call says when the connection dropped (4408 or 1008) with a turn open. */
export const DROPPED_SENTENCE = 'The connection dropped. Please say that again.';

/** The sentence for a lost turn, by the close that lost it. */
export const lostSentence = (code: number | undefined): string =>
  code !== undefined && DROPPED_CODES.has(code) ? DROPPED_SENTENCE : RESTART_SENTENCE;

/** `text` with the restart sentence after it when the stream lost a turn. */
export const withRestartNote = (text: string, lost: boolean): string => (lost ? `${text} ${RESTART_SENTENCE}` : text);

/**
 * Whether the machine has a turn in flight, read from one of its snapshots: a turn has begun (`turn` > 0) and its outcome
 * has not arrived yet (`last` is that turn's, once it is sent, heard, dropped, failed or cancelled). It holds through the
 * Muted state too, which hides the machine's phase.
 */
export function turnInFlight(snapshot: {
  readonly turn: number;
  readonly last?: { readonly turn: number } | undefined;
}): boolean {
  return snapshot.turn > 0 && snapshot.last?.turn !== snapshot.turn;
}

/** The sentence when voice mode could not be started or kept because the machine cannot be reached. */
export const unreachableSentence = (machine: string): string =>
  `${machine} cannot be reached. Voice mode listens on your machine only, so nothing was started.`;

/** The sentence when the stream could not be reopened {@link RECONNECT_ATTEMPTS} times in a row. */
export const reconnectFailedSentence = (machine: string): string =>
  `Lost ${machine} and could not reconnect. Voice mode listens on your machine only.`;
