import { type HeardWord, hasStopWord, isStopOnly, isStopWordOnly, wordsOf } from '../../../contract/index.ts';
import type { ScoredWindow } from './reading.ts';

/**
 * WHERE A STOP WORD WAS SAID, AND WHETHER THE CALLER WAS SPEAKING THERE. Pure. A continuous TV keeps one turn open over the reply, and
 * the caller's "Stop." can fall anywhere in it; only the daemon holds both clocks (the engine's words and the voice windows, both in
 * ms from the start of the turn's audio), so it is the daemon that ties a stop word to the caller BY TIME.
 */

/** A stretch of the turn's audio (ms from its start) in which a stop word was said. */
export interface StopSpan {
  readonly startMs: number;
  readonly endMs: number;
  /** The stop word (or phrase) as the engine wrote it, so a rule can ask what the same words would mean said alone. */
  readonly text: string;
}

/** How much of a stop word a window of the caller must cover (or all of it, when it is shorter): a word she said, not a brush with its edge. */
const TIE_OVERLAP_MS = 200;

/** The runs of `words` (inclusive index pairs) that stop the reply: a stop word, or a stop phrase ("hold on", "shut up") as one. */
function stopRuns(words: readonly string[]): readonly (readonly [number, number])[] {
  const runs: [number, number][] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? '';
    const next = words[at + 1];
    if (hasStopWord(word)) runs.push([at, at]);
    // a phrase is two words that stop only together ("hold on", "shut up"), never a word beside a stop word of its own
    else if (next !== undefined && !hasStopWord(next) && hasStopWord(`${word} ${next}`)) {
      runs.push([at, at + 1]);
      at += 1;
    }
  }
  return runs;
}

/** How many stop words (or phrases) a text holds. */
export const stopCount = (text: string): number => stopRuns(wordsOf(text)).length;

/** The stop words of a decode, with the engine's own times for them. */
export function stopSpansOf(words: readonly HeardWord[]): readonly StopSpan[] {
  return stopRuns(words.map(word => word.text)).map(([first, last]) => ({
    startMs: words[first]?.startMs ?? 0,
    endMs: words[last]?.endMs ?? 0,
    text: words
      .slice(first, last + 1)
      .map(word => word.text)
      .join(' '),
  }));
}

/** Whether a window the lock labelled as the caller (`me`: at least the bare-stop bar) covers a stop word's time. */
export function tiedToCaller(windows: readonly ScoredWindow[], stops: readonly StopSpan[]): boolean {
  return windows.some(
    window =>
      window.label === 'me' &&
      stops.some(stop => {
        const shared = Math.min(window.endMs, stop.endMs) - Math.max(window.startMs, stop.startMs);
        return shared >= Math.min(TIE_OVERLAP_MS, stop.endMs - stop.startMs);
      }),
  );
}

/** How far an engine's word time may miss a window's edge and still be held by it (word times jitter by a frame or two). */
const HELD_SLACK_MS = 50;

/**
 * Whether a window of the caller (`me`) holds a stop word WHOLE by the engine's own word times: the proof for stopping the WORK, which
 * is stricter than {@link tiedToCaller} (a brush with a stop word's edge cuts only the reply's audio). Pass only stops that came from
 * engine word times: a decode's span is not a word's time. At this grain a stop word wholly inside her window with some other
 * voice's saying it is not told apart (a declared gap); one that only brushes her window is never taken.
 */
export function heldByCaller(windows: readonly ScoredWindow[], stops: readonly StopSpan[]): boolean {
  return windows.some(
    window =>
      window.label === 'me' &&
      stops.some(stop => stop.startMs >= window.startMs - HELD_SLACK_MS && stop.endMs <= window.endMs + HELD_SLACK_MS),
  );
}

/**
 * The stop words that would have stopped the WORK had the caller said them with no other voice in the room: the same word set and the
 * same over-the-reply condition as the plain path. Over the reply that is a bare stop word ("stop", "wait", "pause", "cancel", "hold
 * on", "shut up"; never "no", which is an answer); with the reply not playing (just after its sound) only the literal "stop". Another
 * voice in the room must not change what the caller's own words mean.
 */
export function workStops(stops: readonly StopSpan[], overReply: boolean): readonly StopSpan[] {
  return stops.filter(stop => (overReply ? isStopWordOnly(stop.text) : isStopOnly(stop.text)));
}
