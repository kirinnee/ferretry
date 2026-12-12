import type { VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { joinSlice } from '../google/seams.ts';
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
/** …the last this many seconds, stitched onto the words already heard. */
const NATIVE_WINDOW = seconds(8);
/** An interim decode that took longer than this (ms) makes the next tick wait: the engine is busy and must not be kept so. */
const SLOW_DECODE_MS = 1000;
/** The words of a window searched for in the words so far: how many are compared at the seam, and how many a seam must agree on. */
const SEAM_WORDS = 4;
/** How many words at the window's opening may be a revised or new wording before the words that repeat what was heard. */
const MAX_LEAD = 14;
/**
 * A seam behind more than one leading word is only believed when this many words agree, however few words remain after it (a short
 * chance match must never cut the text), and when the agreeing words reach the end of what was heard: a window runs on past that end,
 * so a match left in the middle of the old words is a coincidence, not the overlap.
 */
const FAR_SEAM_WORDS = 3;

/** Which engine decodes: native keeps live words the whole turn, WebAssembly only for a short one. */
export type OfflineRuntime = 'native' | 'wasm';

export interface OfflineTurnParts {
  /** Decodes one whole take: the sherpa engines have no stream, so a turn is the take so far. */
  readonly transcribe: (samples: Float32Array) => Promise<VoiceTranscription>;
  /** Ends the engine's thread now: a decode cannot be interrupted, so a stuck one is left behind with it. */
  readonly abandon: () => void;
  /** The engine that decodes; absent is WebAssembly (the shorter, safer budget). */
  readonly runtime?: OfflineRuntime;
  /** A monotonic clock in milliseconds, to time each interim decode. */
  readonly nowMs?: () => number;
}

const wordsOf = (text: string): string[] => text.split(/\s+/u).filter(word => word !== '');
const key = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Puts the words of a decoded WINDOW (the end of the turn) onto the words heard so far (`before`, which reach past where the window
 * begins). The window's first words are looked for among the last words of `before`; at the best agreement the old words from there
 * on are replaced by the window's. A window whose opening was cut at its edge, or heard differently the second time, may skip up to `MAX_LEAD` words before the
 * seam (the further it skips, the more words must agree). With no seam found
 * (the window starts after everything heard) it is joined like a Google slice, which drops a short repeat.
 */
export function stitchWindow(before: string, window: string): string {
  const old = wordsOf(before);
  const next = wordsOf(window);
  if (old.length === 0 || next.length === 0) return [...old, ...next].join(' ');
  const keys = old.map(key);
  let best: { at: number; lead: number; run: number } | undefined;
  const from = Math.max(0, old.length - next.length - SEAM_WORDS - 4);
  for (let lead = 0; lead <= MAX_LEAD && lead < next.length; lead += 1)
    for (let at = from; at < old.length; at += 1) {
      let run = 0;
      while (
        at + run < old.length &&
        lead + run < next.length &&
        keys[at + run] !== '' &&
        keys[at + run] === key(next[lead + run] ?? '')
      )
        run += 1;
      // A seam needs two agreeing words (one when the window is a single word); behind a longer lead it needs all of
      // `FAR_SEAM_WORDS` and must end at the end of the old words (one may have been heard differently). The longest wins, the
      // earliest on a tie.
      const near = lead <= 1;
      const ok = near ? run >= Math.min(2, next.length - lead) : run >= FAR_SEAM_WORDS && old.length - (at + run) <= 1;
      if (run > 0 && ok && (best === undefined || run > best.run)) best = { at, lead, run };
    }
  if (best === undefined) return joinSlice(before, window);
  return [...old.slice(0, best.at), ...next.slice(best.lead)].join(' ');
}

/**
 * A TURN ON AN ENGINE THAT CANNOT STREAM (today's sherpa-onnx, native or WebAssembly: the fallback when Google's engine cannot
 * run here). It keeps the audio and shows interim words by decoding what has arrived: the first at 0.6 s of speech, then every
 * 1.2 s, never waiting for one (a decode already running is not queued behind, and one that was slow makes the next tick wait).
 * Native keeps this up for the whole turn: past 12 s only the last 8 s is decoded and stitched onto the words already heard, so the
 * cost of a tick stays flat and the words never freeze. WebAssembly stops at 5 s. The whole turn is decoded at `finish`.
 */
export class OfflineTurn implements VoiceTurn {
  private chunks: Float32Array[] = [];
  private length = 0;
  private decodedAt = 0;
  private started = false;
  private slow = false;
  private interim: Promise<void> | undefined;
  private latest: string | undefined;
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
    const windowed = this.native && this.length > NATIVE_WHOLE_MAX;
    const samples = windowed ? all.slice(this.length - NATIVE_WINDOW) : all.slice();
    const began = this.nowMs();
    this.interim = this.parts
      .transcribe(samples)
      .then(
        heard => {
          this.slow = this.nowMs() - began > SLOW_DECODE_MS;
          this.latest = windowed && this.latest !== undefined ? stitchWindow(this.latest, heard.text) : heard.text;
        },
        () => {
          this.slow = true;
        },
      )
      .finally(() => {
        this.interim = undefined;
      });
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
    }
  }

  cancel(): void {
    if (this.over) return;
    this.over = true;
    // Only the decode somebody waits for is worth ending the thread over; an interim decode is just dropped.
    if (this.finishing) this.parts.abandon();
  }
}
