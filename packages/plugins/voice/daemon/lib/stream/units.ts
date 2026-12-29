import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type LinkClass,
  PRE_ROLL_UNITS,
  PROOF_WINDOW_MS,
  SILENT_PHONE_MS,
  type LineCaption,
  type ReplyAudio,
  type ReplyState,
  type ReplyWhy,
  type StreamSnapshot,
  UNIT_MS,
  WORDS_MAX_CHARS,
  encodeDownlinkUnit,
  snapshotBytes,
  snapshotJsonMaxOf,
} from '../../../contract/index.ts';
import type { KeptEntry, KeptOffer } from './kept.ts';

/**
 * The unit framing of a stream (moved out of the dispatcher in V-0, made class-sized in V-2): what rate an uplink may arrive at, which nonce a
 * device echoed, how the transcript is cut to fit the 1,024-byte snapshot slot, and how one downlink unit is packed. Nothing
 * here knows about turns, ferrets or the engine.
 */

/** The units an uplink may be ahead of real time: the longest stall that is not a silent phone, and 1 s more (6 s). */
const SLACK_UNITS = (SILENT_PHONE_MS + 1_000) / UNIT_MS;
/** How much faster than the daemon's clock a phone's audio clock may run for ever (twice the 1,000 ppm of a poor one). */
const DRIFT_SHARE = 0.002;
/** What the pre-roll bucket holds: four releases, as a stall or a slowdown delivers them close together. */
const PRE_ROLL_CAPACITY = 4 * PRE_ROLL_UNITS;
/** One unit of the pre-roll bucket, which counts in thousandths so that whole milliseconds refill it exactly. */
const PRE_ROLL_CREDIT = 1_000;
const ISSUED_KEPT = 32;
/** A backed-up socket (the browser stopped reading) ends the stream rather than growing without bound. */
export const MAX_BUFFERED = 64 * 1024;

/** Float samples in [-1, 1] as the 16-bit integers the Opus encoder takes. */
export const toInt16 = (samples: Float32Array): Int16Array => {
  const out = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1)
    out[index] = Math.max(-32768, Math.min(32767, Math.round((samples[index] ?? 0) * 32767)));
  return out;
};

/**
 * How fast the uplink may arrive: a stream that sends faster than real time is closed. TWO budgets, neither spending the other.
 *
 * THE CATCH-UP: the units COUNTED never pass what real time could have sent since the first one (one every 40 ms, and 0.2% more
 * for an audio clock that runs fast) plus {@link SLACK_UNITS}, 6 s of units (the clock starts at the first arrival, so an opening stall has no real time behind it). A source that never gets ahead of real time is
 * admitted for ever, however its delivery stalls and catches up (a tunnel that trickles and bursts: it can only deliver what the
 * phone really sent); one that does gets ahead by its surplus a second and runs out of slack: twice real time in about 6 s,
 * 1.2x in about 30 s. (A gap past `SILENT_PHONE_MS` closes the stream as a silent phone regardless.)
 *
 * THE PRE-ROLL: what a barge-in releases, which an honest phone sends on top of real time and marks, is not counted. It has its
 * own bucket: {@link PRE_ROLL_CAPACITY} units, full at the start, refilled at {@link PRE_ROLL_UNITS} a second, so a barge-in
 * every second is always admitted. The mark is the phone's word, so at most {@link PRE_ROLL_UNITS} marked units in a row come
 * out of the bucket. Past either bound a marked unit counts like any other, so a device that lies can hold about 1.6x real time and no
 * more.
 */
export class UplinkRate {
  private first: number | undefined;
  private last = 0;
  private counted = 0;
  private credit = PRE_ROLL_CAPACITY * PRE_ROLL_CREDIT;
  /** Marked units in a row, up to this one. */
  private run = 0;

  /** Records one arrival; `false` when the stream is past its allowance. */
  admit(now: number, preRoll = false): boolean {
    if (this.first === undefined) {
      this.first = now;
      this.last = now;
    }
    const realTime = Math.max(0, now - this.first) / UNIT_MS;
    // PRE_ROLL_UNITS a second is that many thousandths a millisecond.
    const refill = Math.max(0, now - this.last) * PRE_ROLL_UNITS;
    this.credit = Math.min(PRE_ROLL_CAPACITY * PRE_ROLL_CREDIT, this.credit + refill);
    this.last = now;
    this.run = preRoll ? this.run + 1 : 0;
    if (preRoll && this.run <= PRE_ROLL_UNITS && this.credit >= PRE_ROLL_CREDIT) this.credit -= PRE_ROLL_CREDIT;
    else this.counted += 1;
    return this.counted <= realTime * (1 + DRIFT_SHARE) + SLACK_UNITS;
  }
}

/**
 * The nonces this stream issued, and which of them the device has echoed back. A send waits for an echo of a nonce issued AFTER
 * the pause (O1); {@link proof} is that wait.
 */
export class NonceLedger {
  private readonly issued = new Map<string, number>();
  private emitSeq = 0;
  private echoSeq = -1;
  private wake: (() => void) | undefined;

  /** The sequence of the newest nonce issued: what a turn records when its pause is heard (the very next nonce is after it). */
  get last(): number {
    return this.emitSeq - 1;
  }

  issue(nonce: string): void {
    this.issued.set(nonce, this.emitSeq);
    this.emitSeq += 1;
    if (this.issued.size > ISSUED_KEPT) this.issued.delete(this.issued.keys().next().value as string);
  }

  /** The device says it saw this nonce. An unknown or older one changes nothing. */
  echo(nonce: string): void {
    const seq = this.issued.get(nonce);
    if (seq === undefined || seq <= this.echoSeq) return;
    this.echoSeq = seq;
    this.wake?.();
  }

  /** Waits for an echo of a nonce issued after `after`, for at most {@link PROOF_WINDOW_MS}. */
  async proof(after: number, clock: Pick<Clock, 'after'>): Promise<boolean> {
    if (this.echoSeq > after) return true;
    return await new Promise<boolean>(resolve => {
      const done = (value: boolean): void => {
        cancel();
        this.wake = undefined;
        resolve(value);
      };
      const cancel = clock.after(milliseconds(PROOF_WINDOW_MS), () => done(this.echoSeq > after));
      this.wake = () => {
        if (this.echoSeq > after) done(true);
      };
    });
  }

  /** The stream is over: a send that is still waiting is answered now. */
  release(): void {
    this.wake?.();
  }
}

/** The transcript of the turn being sent to the device, a fragment at a time. */
export interface PendingWords {
  readonly turn: number;
  readonly rev: number;
  readonly text: string;
  /** How much of `text` has gone down already. */
  offset: number;
  readonly final: boolean;
}

export const newWords = (
  words: PendingWords | undefined,
  turn: number,
  text: string,
  final: boolean,
): PendingWords | undefined => {
  const rev = (words?.rev ?? -1) + 1;
  if (words?.text === text && words.final === final) return words;
  return { turn, rev, text: text.slice(0, WORDS_MAX_CHARS), offset: 0, final };
};

/** The next piece of the words that fits in this unit's snapshot slot, advancing the words' offset. */
function withWords(linkClass: LinkClass, base: StreamSnapshot, words: PendingWords | undefined): StreamSnapshot {
  if (words === undefined || words.offset >= words.text.length) return base;
  const fits = (length: number): StreamSnapshot => ({
    ...base,
    words: {
      turn: words.turn,
      rev: words.rev,
      offset: words.offset,
      total: words.text.length,
      text: words.text.slice(words.offset, words.offset + length),
      final: words.final,
    },
  });
  let low = 0;
  let high = words.text.length - words.offset;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (snapshotBytes(fits(middle)) <= snapshotJsonMaxOf(linkClass)) low = middle;
    else high = middle - 1;
  }
  // Never cut a surrogate pair in half: the other half would not be valid text on its own.
  const edge = words.text.charCodeAt(words.offset + low - 1);
  if (low > 1 && edge >= 0xd800 && edge <= 0xdbff) low -= 1;
  if (low === 0) return base;
  const chunk = fits(low);
  words.offset += low;
  return chunk;
}

/**
 * A fatal refusal says its sentence in the very unit that closes the stream, and the class A slot is only 510 bytes: when the
 * snapshot would not fit, what the person can do without (the words in flight, the last outcome, the counters) goes first. The
 * refusal itself, the state, the nonce and the audio the packets belong to never do.
 */
function fitSnapshot(linkClass: LinkClass, snapshot: StreamSnapshot): StreamSnapshot {
  let fitted = snapshot;
  for (const drop of ['words', 'last', 'scanned', 'reply', 'line', 'kept', 'speaker'] as const) {
    if (snapshotBytes(fitted) <= snapshotJsonMaxOf(linkClass)) break;
    const { [drop]: _gone, ...rest } = fitted;
    fitted = rest as StreamSnapshot;
  }
  return fitted;
}

/** What one downlink unit is made of beyond the base snapshot. */
export interface UnitParts {
  readonly linkClass: LinkClass;
  readonly base: StreamSnapshot;
  readonly words: PendingWords | undefined;
  /** This device's kept words (V-5): the next piece rides in a unit that carries no words piece. */
  readonly kept?: { readonly offer: KeptOffer; readonly entry: KeptEntry | undefined } | undefined;
  /** `undefined`: the stream did not ask for the reply voice, so its audio area is empty. */
  readonly reply:
    | {
        readonly state: ReplyState | undefined;
        /** Why it does not speak, beside a state that is not `ready`. */
        readonly why?: ReplyWhy | undefined;
        /** The audio of this unit: its description and its Opus packets (one per 40 ms frame). */
        readonly sound:
          | { readonly audio: ReplyAudio; readonly packets: readonly Uint8Array[]; readonly line?: LineCaption }
          | undefined;
      }
    | undefined;
}

/** The next piece of the kept words that fits `snapshot`'s slot, when the unit carries no piece of the words. */
function withKept(linkClass: LinkClass, snapshot: StreamSnapshot, kept: UnitParts['kept']): StreamSnapshot {
  if (kept === undefined || snapshot.words !== undefined) return snapshot;
  const fragment = kept.offer.next(
    kept.entry,
    each => snapshotBytes({ ...snapshot, kept: each }) <= snapshotJsonMaxOf(linkClass),
  );
  return fragment === undefined ? snapshot : { ...snapshot, kept: fragment };
}

/** One unit: always parseable alone, always carrying a fresh nonce, with the next piece of the words that fits. */
export function packUnit(parts: UnitParts): Uint8Array {
  const { state, why, sound } = parts.reply ?? { state: undefined, why: undefined, sound: undefined };
  const snapshot = withKept(
    parts.linkClass,
    withWords(
      parts.linkClass,
      {
        ...parts.base,
        ...(state === undefined ? {} : { reply: state }),
        ...(why === undefined ? {} : { replyWhy: why }),
        ...(sound === undefined ? {} : { audio: sound.audio }),
        ...(sound?.line === undefined ? {} : { line: sound.line }),
        // The packets' own description rides the same slot, so the words are sized with it in.
        ...(sound === undefined || sound.packets.length === 0
          ? {}
          : { packets: { count: sound.packets.length, lengths: sound.packets.map(packet => packet.length) } }),
      },
      parts.words,
    ),
    parts.kept,
  );
  return encodeDownlinkUnit(parts.linkClass, fitSnapshot(parts.linkClass, snapshot), sound?.packets ?? []);
}
