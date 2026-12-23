/**
 * WHERE A SPOTTED KEYWORD BEGAN, in the audio the worker has fed its stream: how long before the end of that audio (seconds).
 *
 * The library's own clock cannot give it. Its token times count from its automatic reset (after 1.5 s of blank output, most of a
 * reply) and `start_time` stays 0, so `start_time + timestamps[0]` is "since an unknown reset", not "since the stream began": a real
 * "Stop." came out 3.92 s before the end when it began about 0.9 s before (`tests/unit/daemon/keyword-clock.test.ts`).
 *
 * What is exact is the keyword's own span (last - first token time: both on the library's clock). The hit comes a nearly fixed time after
 * the word began, per word, and that delay was measured on the AEC rig (39 hits, quiet and busy, 2026-12-23). Each word takes its
 * MEASURED MINIMUM, so an error falls LATE (inside the word), never before the turn: a keyword placed before its turn is refused.
 */
export interface KeywordResultJson {
  readonly keyword?: string;
  readonly start_time?: number;
  readonly timestamps?: readonly number[];
}

/** Seconds from the word's start to its last token, at the smallest measured value per word. A word without a number takes {@link OTHER_DELAY_S}. */
const DELAY_S: Readonly<Record<string, number>> = { STOP: 0.6, HOLD_ON: 0.32 };

/** The smallest delay measured on any word. */
const OTHER_DELAY_S = 0.32;

export function keywordAgoS(result: KeywordResultJson, fedS: number): number {
  const times = result.timestamps ?? [];
  const span = times.length > 1 ? Math.max(0, (times.at(-1) ?? 0) - (times[0] ?? 0)) : 0;
  const delay = DELAY_S[(result.keyword ?? '').replace(/ /gu, '_')] ?? OTHER_DELAY_S;
  return Math.max(0, Math.min(fedS, span + delay));
}
