import { STREAM_SAMPLE_RATE } from '../../../contract/stream.ts';
import { resolved, type ScoredWindow } from './reading.ts';
import { SPEAKER_THRESHOLDS } from './thresholds.ts';

/**
 * STAGE 2's AUDIO. The turn's `me` windows as ONE stretch of audio, to be embedded once and compared with the current print
 * (`SpeakerLock`, `stageTwoLongScore` and friends). Pure but for {@link TurnAudio}, which only holds the turn's samples.
 *
 * The stretch is cut at the END of the turn, beside the decode, so it is made from the windows embedded SO FAR plus the audio
 * after the last of them (the window in flight and the last one): that tail is the caller's when the newest window was. A turn's
 * last words are then judged on the evidence already in, rather than a second embed waiting for the last window to land.
 */

export interface Range {
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * The stretches of the turn that are the caller's: the union of the `me` windows (they overlap), and the audio after the last
 * window up to `totalMs` when that window is `me`. Empty when no window is.
 */
export function meRanges(windows: readonly ScoredWindow[], totalMs: number, t = SPEAKER_THRESHOLDS): Range[] {
  const labels = resolved(windows, t);
  const out: { startMs: number; endMs: number }[] = [];
  windows.forEach((window, index) => {
    if (labels[index] !== 'me') return;
    const last = out.at(-1);
    if (last !== undefined && window.startMs <= last.endMs) last.endMs = Math.max(last.endMs, window.endMs);
    else out.push({ startMs: window.startMs, endMs: window.endMs });
  });
  const last = out.at(-1);
  const newest = windows.at(-1);
  if (last !== undefined && newest !== undefined && labels.at(-1) === 'me' && last.endMs === newest.endMs)
    last.endMs = Math.max(last.endMs, totalMs);
  return out;
}

/** Seconds a set of ranges holds. */
export const rangesSeconds = (ranges: readonly Range[]): number =>
  ranges.reduce((sum, range) => sum + (range.endMs - range.startMs), 0) / 1000;

/** The ranges cut to their last `seconds` (the end of the stretch is what the next words follow). */
export function lastRanges(ranges: readonly Range[], seconds: number): Range[] {
  let room = seconds * 1000;
  const out: Range[] = [];
  for (const range of ranges.toReversed()) {
    if (room <= 0) break;
    const length = range.endMs - range.startMs;
    out.unshift(length <= room ? range : { startMs: range.endMs - room, endMs: range.endMs });
    room -= length;
  }
  return out;
}

/** The samples of one turn, kept as they were heard so a stretch can be cut from them at its end. Released with the turn. */
export class TurnAudio {
  private chunks: Float32Array[] = [];
  private total = 0;

  push(samples: Float32Array): void {
    if (samples.length === 0) return;
    this.chunks.push(samples);
    this.total += samples.length;
  }

  clear(): void {
    this.chunks = [];
    this.total = 0;
  }

  /** The audio of these ranges (ms from the turn's first sample), end to end. */
  cut(ranges: readonly Range[]): Float32Array {
    const spans = ranges
      .map(range => ({
        from: Math.max(0, Math.round((range.startMs / 1000) * STREAM_SAMPLE_RATE)),
        to: Math.min(this.total, Math.round((range.endMs / 1000) * STREAM_SAMPLE_RATE)),
      }))
      .filter(span => span.to > span.from);
    const out = new Float32Array(spans.reduce((sum, span) => sum + (span.to - span.from), 0));
    let written = 0;
    for (const span of spans) {
      let at = 0;
      for (const chunk of this.chunks) {
        const from = Math.max(span.from, at);
        const to = Math.min(span.to, at + chunk.length);
        if (to > from) {
          out.set(chunk.subarray(from - at, to - at), written);
          written += to - from;
        }
        at += chunk.length;
        if (at >= span.to) break;
      }
    }
    return out;
  }
}

/**
 * Stage 2's audio from the windows in so far: the caller's windows as one stretch, the last `stageTwoMaxSeconds` of it. No
 * samples when it is too short to compare (the short-turn rules judge it), and nothing when there is no caller window at all.
 */
export function callerStretch(
  windows: readonly ScoredWindow[],
  audio: TurnAudio,
  totalMs: number,
): { readonly seconds: number; readonly samples?: Float32Array } | undefined {
  const ranges = lastRanges(meRanges(windows, totalMs), SPEAKER_THRESHOLDS.stageTwoMaxSeconds);
  if (ranges.length === 0) return undefined;
  const seconds = rangesSeconds(ranges);
  return seconds < SPEAKER_THRESHOLDS.stageTwoMidSeconds ? { seconds } : { seconds, samples: audio.cut(ranges) };
}

/** The level of audio in dB relative to full scale (RMS of samples in [-1, 1]); silence is -120. */
export function levelDb(samples: Float32Array): number {
  if (samples.length === 0) return -120;
  let sum = 0;
  for (const value of samples) sum += value * value;
  const rms = Math.sqrt(sum / samples.length);
  return rms > 1e-6 ? 20 * Math.log10(rms) : -120;
}
