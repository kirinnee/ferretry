import type { HeardWord } from '../../../contract/index.ts';
import { SPEAKER_THRESHOLDS } from './thresholds.ts';

/**
 * READING A TURN BY ITS WINDOWS. Pure. A turn is a row of scored windows; this says which of them are the caller's, where the
 * caller's voice ends, and which of the words the engine heard fall in the caller's stretches.
 */

export type WindowLabel = 'me' | 'other' | 'unsure';

/** One window of a turn, scored and labelled as it was embedded (times in ms from the start of the turn's audio). */
export interface ScoredWindow {
  readonly startMs: number;
  readonly endMs: number;
  readonly score: number;
  readonly label: WindowLabel;
}

/** The windows of a turn once the print that labelled them is thrown away ("It's me"): none is the caller's now, whatever it scored. */
export const DISOWNED = { label: 'other', score: 0 } as const;
export const disowned = (windows: readonly ScoredWindow[]): ScoredWindow[] =>
  windows.map(window => ({ ...window, ...DISOWNED }));

/** `me`, `other` or `unsure` for a window of this score, against the bars in `meScore` and `otherScore`. */
export function labelOf(score: number, t = SPEAKER_THRESHOLDS): WindowLabel {
  return score >= t.meScore ? 'me' : score < t.otherScore ? 'other' : 'unsure';
}

/**
 * Every window as `me` or `other`: an `unsure` run takes its neighbours' label (`me` wins when it touches one), and a run with no
 * neighbour at all is decided window by window at the lone bar.
 */
export function resolved(windows: readonly ScoredWindow[], t = SPEAKER_THRESHOLDS): ('me' | 'other')[] {
  const out: ('me' | 'other')[] = [];
  let at = 0;
  while (at < windows.length) {
    const first = windows[at];
    if (first === undefined) break;
    if (first.label !== 'unsure') {
      out.push(first.label);
      at += 1;
      continue;
    }
    let end = at;
    while (windows[end]?.label === 'unsure') end += 1;
    const left = windows[at - 1]?.label;
    const right = windows[end]?.label;
    const shared = left === 'me' || right === 'me' ? 'me' : left === 'other' || right === 'other' ? 'other' : undefined;
    for (let index = at; index < end; index += 1)
      out.push(shared ?? ((windows[index]?.score ?? 0) >= t.loneScore ? 'me' : 'other'));
    at = end;
  }
  return out;
}

/**
 * The end of the caller's voice (ms) when the newest window is another voice, else `undefined` (nothing to cut). Once the lock is
 * locked the stream counts an `other` window as silence for the pause that ends a turn, so a TV cannot hold a turn open: the turn
 * ends at the end of the last window that was not `other` (0 when every window so far was).
 */
export function callerEndMs(windows: readonly ScoredWindow[]): number | undefined {
  if (windows.at(-1)?.label !== 'other') return undefined;
  return windows.findLast(window => window.label !== 'other')?.endMs ?? 0;
}

/** The stretch of the turn each window answers for: from halfway to the window before to halfway to the one after. */
function stretches(windows: readonly ScoredWindow[], totalMs: number): { startMs: number; endMs: number }[] {
  const centres = windows.map(window => (window.startMs + window.endMs) / 2);
  return windows.map((_, index) => ({
    startMs: index === 0 ? 0 : ((centres[index - 1] ?? 0) + (centres[index] ?? 0)) / 2,
    endMs: index === windows.length - 1 ? totalMs : ((centres[index] ?? 0) + (centres[index + 1] ?? 0)) / 2,
  }));
}

/** What a turn comes to: whether any of it is the caller's, and the words that are (all of them when the turn is all the caller). */
export interface TurnReading {
  /** Some of the turn is the caller's voice: false for a turn left with no caller words. */
  readonly hasMe: boolean;
  /** Every window is the caller's (or the engine gave no times and the caller's windows win the turn): `kept` is everything. */
  readonly allMe: boolean;
  /** The words in the caller's stretches; absent when the engine gave no word times. */
  readonly kept?: readonly HeardWord[];
}

/**
 * `windows` are the turn's windows and `totalMs` the length of its audio. With word times each word belongs to the window whose
 * stretch holds its middle; without them the turn goes to the caller when the caller's windows hold at least half of it.
 */
export function readTurn(
  windows: readonly ScoredWindow[],
  totalMs: number,
  words: readonly HeardWord[] | undefined,
  t = SPEAKER_THRESHOLDS,
): TurnReading {
  const labels = resolved(windows, t);
  const mine = labels.map(label => label === 'me');
  if (!mine.some(Boolean)) return { hasMe: false, allMe: false };
  if (mine.every(Boolean)) return { hasMe: true, allMe: true };
  const spans = stretches(windows, totalMs);
  if (words === undefined || words.length === 0) {
    const meMs = spans.reduce((sum, span, index) => sum + (mine[index] === true ? span.endMs - span.startMs : 0), 0);
    const half = meMs * 2 >= totalMs;
    return { hasMe: half, allMe: half };
  }
  const kept = words.filter(word => {
    const middle = (word.startMs + word.endMs) / 2;
    const index = spans.findIndex(span => middle >= span.startMs && middle < span.endMs);
    return mine[index === -1 ? mine.length - 1 : index] === true;
  });
  return { hasMe: kept.length > 0, allMe: kept.length === words.length, kept };
}
