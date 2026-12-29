/**
 * WHETHER THIS COMPUTER IS TOO SLOW TO SPEAK, so that a call is read by the device's own voice from its first word (one voice, always).
 *
 * THE NUMBER is seconds of work for one second of speech AT NORMAL SPEED: a fast computer needs 0.2 to 0.35, two threads 0.91, the
 * WebAssembly engine about 2.3. A person who listens faster does not change it: the voice then slows down to what the computer keeps up
 * with (`keep-up.ts`), it is never called too slow for that.
 *
 * WHAT CALLS IT SLOW. {@link SLOW_FROM} is the edge at which `keep-up.ts` has no room left. A CALL counts all its work over all its
 * speech ({@link CALL_SPEECH_MS} of it or more; shorter calls add up to one), without the first piece after a load, never its worst piece. One call at {@link SURE}
 * or more is slow, or two in a row at the edge or more: a busy evening just over the edge takes nobody's voice. The line Install proves
 * the voice with is slow from {@link SURE} on and counts as one such call from the edge on: it runs beside a download's last work.
 *
 * WHAT CALLS IT FAST AGAIN: {@link FAST_FROM} or less, so it does not go to and fro from call to call. A slow computer is measured again
 * with one line nobody hears, when a call opens {@link AFTER_CALLS_MS} after calls said so, or {@link AFTER_QUIET_MS} after such a line did.
 *
 * NOT MEASURED IS NOT SLOW: nothing is guessed from the processors. What is remembered (over a restart) is numbers only, for one engine
 * with one model and one number of threads: another one is another voice, and begins unmeasured.
 */
const HOUR_MS = 3_600_000;

/** Slow from here on, as the edge of `keep-up.ts` (its `ROOM`). */
const SLOW_FROM = 0.85;
/** One measure is enough from here on: making the speech takes as long as hearing it. */
const SURE = 1;
/** A slow computer is fast again from here down. */
const FAST_FROM = 0.7;
/** The least speech that says anything. Most calls are shorter: whoever makes only those would never be found on a slow computer. */
const CALL_SPEECH_MS = 20_000;
/** How long "slow" by calls stands before it is measured again: they may have been slow because the computer was busy. */
const AFTER_CALLS_MS = HOUR_MS;
/** How long "slow" by a line made for nobody stands. */
const AFTER_QUIET_MS = 24 * HOUR_MS;

/** What is remembered: which voice was measured, and what is known of it. */
export interface PaceDocument {
  /** The engine, its model and its threads. */
  readonly voice: string;
  /** Too slow since `at` (unix ms), said by calls or by a line made for nobody. */
  readonly slow?: { readonly at: number; readonly by: 'calls' | 'line' };
  /** The last measure was at the edge or more, and not enough alone. */
  readonly near?: true;
}

/** Where it is remembered. A document that cannot be read is no document. */
export interface PaceStorePort {
  read(): Promise<PaceDocument | undefined>;
  write(document: PaceDocument): Promise<void>;
}

/** `fast`: it speaks (also: not measured). `slow`: it does not. `due`: slow as far as is known, and to be measured again now. */
type PaceKnown = 'fast' | 'slow' | 'due';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What a stored document says, or `undefined` for one this version cannot read: the computer is then unmeasured. */
export function parsePace(raw: unknown): PaceDocument | undefined {
  if (!isRecord(raw) || typeof raw.voice !== 'string') return undefined;
  const { slow } = raw;
  const said: PaceDocument['slow'] =
    isRecord(slow) &&
    typeof slow.at === 'number' &&
    Number.isFinite(slow.at) &&
    (slow.by === 'calls' || slow.by === 'line')
      ? { at: slow.at, by: slow.by }
      : undefined;
  return {
    voice: raw.voice,
    ...(said === undefined ? {} : { slow: said }),
    ...(raw.near === true ? { near: true as const } : {}),
  };
}

export class ReplyPace {
  private document: PaceDocument | undefined;
  private read: Promise<void> | undefined;
  private written: Promise<void> = Promise.resolve();
  /** The calls not judged yet: the voice they were made with, and all its work and speech so far. */
  private open: { readonly voice: string; work: number; speech: number } | undefined;

  constructor(
    private readonly store: PaceStorePort,
    private readonly nowMs: () => number,
    private readonly log: { info(message: string, fields: Readonly<Record<string, string | number | boolean>>): void },
  ) {}

  private async known(voice: string): Promise<PaceDocument> {
    this.read ??= (async () => {
      this.document = await this.store.read().catch(() => undefined);
    })();
    await this.read;
    return this.document?.voice === voice ? this.document : { voice };
  }

  async of(voice: string): Promise<PaceKnown> {
    const { slow } = await this.known(voice);
    if (slow === undefined) return 'fast';
    const stands = slow.by === 'calls' ? AFTER_CALLS_MS : AFTER_QUIET_MS;
    const age = this.nowMs() - slow.at;
    // A clock that was set back would keep it slow for as long as it was wrong: a time in the future is no time.
    return age >= 0 && age < stands ? 'slow' : 'due';
  }

  /** Install proved the voice with a line: `factor` is its work over its speech. What was known before of this voice is replaced. */
  async proved(voice: string, factor: number): Promise<void> {
    await this.known(voice);
    if (factor >= SURE) await this.keep({ voice, slow: { at: this.nowMs(), by: 'line' } }, factor);
    else await this.keep(factor >= SLOW_FROM ? { voice, near: true } : { voice }, factor);
  }

  /** The line made for nobody when a call opened: whether the computer may speak from now on. */
  async measured(voice: string, factor: number): Promise<boolean> {
    await this.known(voice);
    const fast = factor <= FAST_FROM;
    await this.keep(fast ? { voice } : { voice, slow: { at: this.nowMs(), by: 'line' } }, factor);
    return fast;
  }

  /** One piece of a call was made: `workMs` for speech that lasts `speechMs` at normal speed. */
  note(voice: string, workMs: number, speechMs: number): void {
    if (!(workMs > 0) || !(speechMs > 0)) return;
    if (this.open?.voice !== voice) this.open = { voice, work: 0, speech: 0 };
    this.open.work += workMs;
    this.open.speech += speechMs;
  }

  /** The last open call is over: what it showed is judged, once, or kept for the next one while it is too little. */
  async called(): Promise<void> {
    const { open } = this;
    if (open === undefined || open.speech < CALL_SPEECH_MS) return;
    this.open = undefined;
    const { voice, work, speech } = open;
    const factor = work / speech;
    const before = await this.known(voice);
    if (before.slow !== undefined) {
      // The person asked for this computer's voice anyway, and it kept up: it is nobody's slow computer any more.
      if (factor <= FAST_FROM) await this.keep({ voice }, factor);
      return;
    }
    if (factor >= SURE || (factor >= SLOW_FROM && before.near === true))
      await this.keep({ voice, slow: { at: this.nowMs(), by: 'calls' } }, factor);
    else if (factor >= SLOW_FROM) await this.keep({ voice, near: true }, factor);
    else if (before.near === true) await this.keep({ voice }, factor);
  }

  private async keep(document: PaceDocument, factor: number): Promise<void> {
    this.document = document;
    this.log.info('voice.reply.pace', {
      factor: Math.round(factor * 100) / 100,
      slow: document.slow !== undefined,
      ...(document.slow === undefined ? {} : { by: document.slow.by }),
    });
    // One write after the other; one that fails costs the memory over a restart, never the voice.
    this.written = this.written.then(async () => await this.store.write(document)).catch(() => undefined);
    await this.written;
  }
}
