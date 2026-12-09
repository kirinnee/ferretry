/**
 * The pure rules of voice mode on the phone's own engine (the fallback): when a pause ends an utterance, when a lost
 * machine stream hands the loop to the phone, and what each sentence says. No clock, no browser, no IO.
 *
 * WHY THE PHONE DECIDES THE PAUSE. On the machine, the machine hears the pause and sends. On the phone nothing else is
 * listening, so the phone watches its own microphone level: it has heard speech, then stays quiet for
 * {@link PAUSE_MS}, and that ends the take. The length is the machine's own (`docs/voice/stream.md` › The voice stream), so
 * the same person gets the same rhythm on either engine.
 */

/** How long a quiet stretch after speech ends an utterance. The machine's pause. */
export const PAUSE_MS = 1_500;

/** Above this RMS level (0..1) the microphone is heard to carry speech: twice the dictation meter's no-signal floor. */
export const SPEECH_LEVEL = 0.016;

/** Close codes that mean the person or the owner said no, not that the machine failed: the phone must not route round them. */
const REFUSED_CODES: ReadonlySet<number> = new Set([4401, 4403]);

/**
 * Whether a voice stream that ended should hand the loop to the phone. A normal end (the person pressed End) does not,
 * and neither does a refusal of permission (4401: voice narrowed for this device, 4403: the fleet permission is missing):
 * the phone would be doing what the owner just said this device may not. Everything else is a machine that could not
 * serve voice mode, which is exactly what the fallback is for.
 */
export function shouldFallBack(ended: { readonly code: number | undefined }): boolean {
  if (ended.code === 1000) return false;
  return ended.code === undefined || !REFUSED_CODES.has(ended.code);
}

/** The sentence a lost machine leaves in the panel's banner. `sentence` is the machine's own, when it said why. */
export function lostBanner(machine: string, code: number | undefined, sentence: string | undefined): string {
  if (sentence !== undefined && sentence !== '')
    return `${sentence} Voice mode carries on with this phone's own speech.`;
  if (code === 4408)
    return `${machine} stopped hearing this phone, so voice mode carries on with this phone's own speech.`;
  if (code === 4429)
    return `${machine} is already serving voice chats, so voice mode carries on with this phone's own speech.`;
  if (code === 4450) return `${machine} could not keep up, so voice mode carries on with this phone's own speech.`;
  return `Lost ${machine}, so voice mode carries on with this phone's own speech.`;
}

/** The banner when the machine could not be reached at all on press. */
export const unreachableBanner = (machine: string): string =>
  `${machine} cannot be reached, so voice mode runs on this phone's own speech.`;

/** The banner when the person chose to keep audio on this phone. */
export const keptOnPhoneBanner = 'You chose to keep audio on this phone, so voice mode runs on its own speech.';

/** The banner when this device is on a slow link (high performance mode): the machine's stream is never opened. */
export const slowLinkBanner = "Slow connection: using this phone's speech";

/** The banner when the handoff ran out of time before the machine confirmed it had the person's last words. */
export const slowLinkUnconfirmedBanner =
  "Slow connection: switched to this phone's speech; your last words may not have been sent";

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
  if (!inFlight || (ended.sentence !== undefined && ended.sentence !== '')) return false;
  if (!shouldFallBack(ended)) return false;
  return ended.code === undefined || ended.code < 4000;
}

/** `text` with the restart sentence after it when the stream lost a turn. */
export const withRestartNote = (text: string, lost: boolean): string => (lost ? `${text} ${RESTART_SENTENCE}` : text);

/** User-safe reasons for the machine's fixed failure codes; a code not listed here gives no reason (never the raw code). */
const NOT_SENT_REASON: Readonly<Record<string, string>> = {
  send_refused: 'the ferret could not take them',
  fleet_not_granted: 'this device may not talk to ferrets on the machine',
  phone_silent: 'this device did not answer the machine in time',
  engine_timeout: 'the machine took too long to turn them into words',
  engine_behind: 'the machine could not keep up',
};

/**
 * The banner when the machine's turn in flight at the handoff ended in a definite failure (failed or cancelled): the person's
 * last words were NOT sent, said plainly, with the machine's reason when it is one a person can read.
 */
export function slowLinkNotSentBanner(code: string | undefined): string {
  const reason = code !== undefined && Object.hasOwn(NOT_SENT_REASON, code) ? NOT_SENT_REASON[code] : undefined;
  return `Slow connection: switched to this phone's speech; your last words were not sent${reason === undefined ? '' : ` (${reason})`}`;
}

/**
 * The most a slow-link handoff waits for the machine to settle a turn that is in flight (the person is talking, or the
 * machine is turning their words into text and handing them to the ferret) or audio already sent has not been looked at yet.
 * The machine's own finish is a 5 s base plus half the turn's length, then a 1 s proof the phone is still there, then the send:
 * a sentence settles well inside this. Past it the phone takes over and says the words in flight may be lost.
 */
export const HANDOFF_WAIT_MS = 30_000;

/** The sentence said while a handoff waits for the machine to finish the turn in flight. */
export const slowLinkWaitingNote = "Slow connection: finishing what you said, then using this phone's speech.";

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

/**
 * Hears the end of an utterance in a stream of microphone levels. Feed it each reading with its time; it answers `true`
 * once, at the first reading where speech was heard and {@link PAUSE_MS} of quiet has followed, then starts over. Quiet
 * before any speech is not a pause (the person has not started), and speech again cancels a pause in progress.
 */
export class PauseWatcher {
  readonly #pauseMs: number;
  readonly #speechLevel: number;
  #heard = false;
  #quietSince: number | null = null;

  constructor(pauseMs: number = PAUSE_MS, speechLevel: number = SPEECH_LEVEL) {
    this.#pauseMs = pauseMs;
    this.#speechLevel = speechLevel;
  }

  /** Whether speech has been heard in this take. */
  get heardSpeech(): boolean {
    return this.#heard;
  }

  feed(level: number, now: number): boolean {
    if (Number.isFinite(level) && level > this.#speechLevel) {
      this.#heard = true;
      this.#quietSince = null;
      return false;
    }
    if (!this.#heard) return false;
    this.#quietSince ??= now;
    if (now - this.#quietSince < this.#pauseMs) return false;
    this.reset();
    return true;
  }

  reset(): void {
    this.#heard = false;
    this.#quietSince = null;
  }
}
