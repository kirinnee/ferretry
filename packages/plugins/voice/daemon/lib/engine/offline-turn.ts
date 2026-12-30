import type { HeardWord, TurnDecode, VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { SPEECH_SAMPLE_RATE } from './protocol.ts';

const seconds = (value: number): number => Math.round(value * SPEECH_SAMPLE_RATE);

/** The first interim words come as soon as this much speech has arrived (measured: first words at 1.3 s before, with the first decode at 1.2 s). */
const FIRST_INTERIM = seconds(0.6);
/** After the first, the words so far are re-decoded this often (in audio). */
const INTERIM_EVERY = seconds(1.2);
/** WebAssembly decodes a 5 s take in 1.76 s, so it only shows interim words while the turn is that short. */
const WASM_INTERIM_MAX = seconds(5);
/** Native decodes 14 s in about one second: its interim words last the whole turn, but past this the decode is of the end only… */
const NATIVE_WHOLE_MAX = seconds(12);
/** …about the last this many seconds: the words from where the settled ones end (`settleWindow`). */
const NATIVE_WINDOW = seconds(8);
/** An interim decode that took longer than this (ms) makes the next tick wait: the engine is busy and must not be kept so. */
const SLOW_DECODE_MS = 1000;
/** Parakeet hears in 80 ms frames: a window starts on that grid, so its token times fall on the same frames as before. */
const FRAME = seconds(0.08);
/** How much already-settled audio a window decodes in front of the cut, so the first new word is heard with what came before it. */
const CONTEXT = seconds(1);
/**
 * A word is settled (shown from then on as it is, never decoded again) once it ended this long before the end of the audio its
 * decode was given: by then the decoder has heard plenty after it. Sized so a window is about `NATIVE_WINDOW`: the context, this,
 * and one tick of new audio.
 */
const SETTLED = NATIVE_WINDOW - CONTEXT - INTERIM_EVERY;
/**
 * A cut goes only between two words this far apart (the last token of one to the first of the next, ms), half way: a token's time
 * can move by a frame (80 ms) between two decodes of the same audio, so each side keeps more than a frame of room. Measured: with
 * 160 ms a settled "the" moved onto the cut and was said twice.
 */
const MIN_CUT_GAP_MS = 240;
/** Of the words ready to settle, the cut goes in the widest gap (a pause, if there is one) among those that ended in this last span. */
const CUT_SPAN_MS = 2400;

/** Which engine decodes: native keeps live words the whole turn, WebAssembly only for a short one. */
export type OfflineRuntime = 'native' | 'wasm';

export interface OfflineTurnParts {
  /** Decodes one whole take: the sherpa engines have no stream, so a turn is the take so far. */
  readonly transcribe: (samples: Float32Array) => Promise<VoiceTranscription>;
  /** Ends the engine's thread now: a decode cannot be interrupted, so a stuck one is left behind with it. */
  readonly abandon: () => void;
  /** The turn holds the engine no more: finished or given up, told once. */
  readonly over?: () => void;
  /** The engine that decodes; absent is WebAssembly (the shorter, safer budget). */
  readonly runtime?: OfflineRuntime;
  /** A monotonic clock in milliseconds, to time each interim decode. */
  readonly nowMs?: () => number;
}

const ms = (samples: number): number => (samples / SPEECH_SAMPLE_RATE) * 1000;
const samplesOf = (milliseconds: number): number => Math.round((milliseconds / 1000) * SPEECH_SAMPLE_RATE);

/** Where the words a window decoded begin: the cut, less some settled audio for context, on the decoder's frame grid. */
export const windowStart = (cut: number): number => Math.max(0, Math.floor((cut - CONTEXT) / FRAME) * FRAME);

/** The words settled so far and the audio time they end at: every word heard later starts after `cut`. */
export interface Settled {
  readonly words: readonly string[];
  /** In samples from the start of the turn. */
  readonly cut: number;
  /**
   * The last settled word and where its decode put it (ms into the turn). A decode can move a token by a frame, and where words
   * are 160 ms apart a cut half way leaves no room for that, so the next decode finds the boundary by this word (its text and a
   * time within a frame), and only without it by the cut's time.
   */
  readonly tail?: { readonly text: string; readonly startMs: number };
}

/** Where the settled tail is in a decode: the word with its text whose start is nearest, within a frame (80 ms) either way. */
function findTail(words: readonly HeardWord[], tail: { readonly text: string; readonly startMs: number }): number {
  let found = -1;
  let nearest = ms(FRAME);
  words.forEach((word, index) => {
    const off = Math.abs(word.startMs - tail.startMs);
    if (word.text === tail.text && off <= nearest) {
      found = index;
      nearest = off;
    }
  });
  return found;
}

/**
 * Where to cut when no gap reaches `MIN_CUT_GAP_MS`: among the words ready to settle that ended in the last `CUT_SPAN_MS` (all of
 * them if none did), the widest gap between two words, a later one when equal, half way between them. Where the words touch (no
 * gap at all) the cut is where the earlier word ENDS, or where the next one starts if that is sooner: a boundary between two
 * words, never inside one. Nothing is cut when there is no word with a successor to cut after.
 */
function denseCut(
  fresh: readonly HeardWord[],
  ripe: number,
): { readonly index: number; readonly cutMs: number } | undefined {
  const pick = (recentOnly: boolean): number => {
    let best = -1;
    let widest = Number.NEGATIVE_INFINITY;
    for (let index = 0; index + 1 < fresh.length; index += 1) {
      const word = fresh[index];
      const next = fresh[index + 1];
      if (word === undefined || next === undefined || word.endMs > ripe) break;
      if (recentOnly && word.endMs <= ripe - CUT_SPAN_MS) continue;
      const gap = next.startMs - word.lastMs;
      if (gap >= widest) {
        best = index;
        widest = gap;
      }
    }
    return best;
  };
  const index = pick(true) >= 0 ? pick(true) : pick(false);
  const word = fresh[index];
  const next = fresh[index + 1];
  if (word === undefined || next === undefined) return undefined;
  if (next.startMs > word.lastMs) return { index, cutMs: (word.lastMs + next.startMs) / 2 };
  const boundary = Math.min(word.endMs, next.startMs);
  return boundary > word.startMs ? { index, cutMs: boundary } : undefined;
}

/**
 * Takes one decode of the audio from `from` to `to` (samples into the turn) and the words settled before it, and says what
 * is shown and what is settled now. WORDS ARE CUT BY TIME, NEVER MATCHED BY A PHRASE: of the decode only the words after the cut
 * are new (the window began a second earlier, and those words are already shown) — the cut is told by the one settled tail word
 * (its text and a start within a frame, so a token that moved by 80 ms neither drops nor repeats a word), and by the cut's time
 * (words that START at or after it) when the tail is not heard again; of those, every word that ended
 * `SETTLED` before `to` is settled, up to a gap between two words wide enough to cut at, and the cut moves to the middle of that
 * gap. A word settled is never changed or removed, so what was shown can only grow at its end.
 */
export function settleWindow(
  settled: Settled,
  heard: readonly HeardWord[],
  from: number,
  to: number,
): { readonly settled: Settled; readonly text: string } {
  const at = (word: HeardWord): HeardWord => ({
    text: word.text,
    startMs: word.startMs + ms(from),
    lastMs: word.lastMs + ms(from),
    endMs: word.endMs + ms(from),
  });
  const everything = heard.map(at);
  // The words after the settled tail when it is found again (a frame of drift either way); else those that start at or after the cut.
  const anchor = settled.tail === undefined ? -1 : findTail(everything, settled.tail);
  const fresh = anchor >= 0 ? everything.slice(anchor + 1) : everything.filter(word => word.startMs >= ms(settled.cut));
  const seen = anchor >= 0 ? everything[anchor] : undefined;
  const ripe = ms(to - SETTLED);
  let upTo = -1;
  let cutMs = 0;
  let widest = 0;
  for (let index = 0; index < fresh.length; index += 1) {
    const word = fresh[index];
    if (word === undefined || word.endMs > ripe) break;
    const next = fresh[index + 1];
    // The last word heard, with nothing after it for as long as `SETTLED`, has the widest gap there is: it is cut at its own end.
    const gap = next === undefined ? Number.POSITIVE_INFINITY : next.startMs - word.lastMs;
    if (gap < MIN_CUT_GAP_MS) continue;
    // A later gap wins when it is as wide, or when the one so far ended before the last span (so a window never stops settling).
    const recent = word.endMs > ripe - CUT_SPAN_MS;
    if (upTo >= 0 && gap < widest && recent && (fresh[upTo]?.endMs ?? 0) > ripe - CUT_SPAN_MS) continue;
    upTo = index;
    widest = gap;
    cutMs = next === undefined ? word.endMs : (word.lastMs + next.startMs) / 2;
  }
  if (upTo < 0) {
    // No gap is wide enough to be sure of (fast, dense speech): a cut must still move, or every decode would grow to the whole turn.
    const fallback = denseCut(fresh, ripe);
    if (fallback !== undefined) {
      upTo = fallback.index;
      cutMs = fallback.cutMs;
    }
  }
  const words = [...settled.words, ...fresh.slice(0, upTo + 1).map(word => word.text)];
  const last = fresh[upTo];
  const next: Settled =
    last !== undefined
      ? { words, cut: Math.max(settled.cut, samplesOf(cutMs)), tail: { text: last.text, startMs: last.startMs } }
      : seen !== undefined
        ? { ...settled, tail: { text: seen.text, startMs: seen.startMs } }
        : settled;
  return { settled: next, text: [...settled.words, ...fresh.map(word => word.text)].join(' ') };
}

/**
 * A TURN ON AN ENGINE THAT CANNOT STREAM (today's sherpa-onnx, native or WebAssembly: the fallback when Google's engine cannot
 * run here). It keeps the audio and shows interim words by decoding what has arrived: the first at 0.6 s of speech, then every
 * 1.2 s, never waiting for one (a decode already running is not queued behind, and one that was slow makes the next tick wait).
 * Native keeps this up for the whole turn: past 12 s the words that ended long enough ago are settled by their audio TIME, and each
 * later decode is of about the last 8 s, from just before where the settled words end, keeping only the words that start after
 * that point (`settleWindow`), so the cost of a tick stays flat, the words never freeze, and nothing is matched by its text. An
 * engine that reports no word times decodes the whole turn instead. WebAssembly stops at 5 s. The whole turn is decoded at `finish`.
 */
export class OfflineTurn implements VoiceTurn {
  private chunks: Float32Array[] = [];
  private length = 0;
  private decodedAt = 0;
  private started = false;
  private slow = false;
  private interim: Promise<void> | undefined;
  private latest: string | undefined;
  /** What `latest` was decoded from, and where the decode before it ended (samples). */
  private latestDecode: TurnDecode | undefined;
  private decodedTo = 0;
  /** The words settled by time, and where in the turn they end. */
  private settled: Settled = { words: [], cut: 0 };
  /** Whether the engine reports word times: without them a window cannot be cut, so the whole turn is decoded. */
  private timed = true;
  private shown: string | undefined;
  private finishing = false;
  private over = false;
  private readonly native: boolean;
  private readonly nowMs: () => number;

  constructor(private readonly parts: OfflineTurnParts) {
    this.native = parts.runtime === 'native';
    this.nowMs = parts.nowMs ?? (() => performance.now());
  }

  private take(): Float32Array {
    const all = new Float32Array(this.length);
    let at = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    this.chunks = [all];
    return all;
  }

  /** Whether an interim decode is due now: nothing running, enough new audio, and the turn short enough for this engine. */
  private due(): boolean {
    if (this.interim !== undefined) return false;
    if (!this.native && this.length > WASM_INTERIM_MAX) return false;
    return this.started ? this.length - this.decodedAt >= INTERIM_EVERY : this.length >= FIRST_INTERIM;
  }

  private decodeInterim(): void {
    this.started = true;
    this.decodedAt = this.length;
    const all = this.take();
    const to = this.length;
    const windowed = this.native && this.timed && to > NATIVE_WHOLE_MAX;
    const from = windowed ? windowStart(this.settled.cut) : 0;
    const samples = all.slice(from, to);
    const began = this.nowMs();
    this.interim = this.parts
      .transcribe(samples)
      .then(
        heard => {
          this.slow = this.nowMs() - began > SLOW_DECODE_MS;
          this.latestDecode = { fromMs: ms(this.decodedTo), toMs: ms(to), ...(windowed ? {} : { words: heard.words }) };
          this.decodedTo = to;
          if (!windowed) this.latest = heard.text;
          else if (heard.words === undefined) {
            // No word times: nothing can be cut, so from now on the whole turn is decoded (a window's text alone is not kept).
            this.timed = false;
            this.settled = { words: [], cut: 0 };
            if (from === 0) this.latest = heard.text;
          } else {
            const next = settleWindow(this.settled, heard.words, from, to);
            this.settled = next.settled;
            this.latest = next.text;
          }
        },
        () => {
          this.slow = true;
        },
      )
      .finally(() => {
        this.interim = undefined;
      });
  }

  get decoded(): TurnDecode | undefined {
    return this.latestDecode;
  }

  async push(samples: Float32Array): Promise<string | undefined> {
    if (this.over) return undefined;
    this.chunks.push(samples);
    this.length += samples.length;
    if (this.due()) {
      if (this.slow) {
        // The last decode was slow: this tick is skipped (not queued), the next one runs.
        this.slow = false;
        this.decodedAt = this.length;
      } else this.decodeInterim();
    }
    if (this.latest === undefined || this.latest === this.shown) return undefined;
    this.shown = this.latest;
    return this.latest;
  }

  async finish(): Promise<VoiceTranscription> {
    this.finishing = true;
    try {
      return await this.parts.transcribe(this.take());
    } finally {
      this.finishing = false;
      this.over = true;
      this.parts.over?.();
    }
  }

  cancel(): void {
    if (this.over) return;
    this.over = true;
    this.parts.over?.();
    // Only the decode somebody waits for is worth ending the thread over; an interim decode is just dropped.
    if (this.finishing) this.parts.abandon();
  }
}
