import type { CallCounts } from './call-counts.ts';
import type { StreamParts } from './parts.ts';

/** What a stream's end log carries: ids, counts and the close code, never a word. */
export interface StreamEnd {
  readonly purpose: string | undefined;
  readonly code: number;
  readonly openedAt: number;
  readonly unitsIn: number;
  readonly linesSpoken: number;
}

/** When and why a stream ended, so a hang can be read off the log. */
export function logStreamEnd(parts: Pick<StreamParts, 'log' | 'clock' | 'streamId'>, end: StreamEnd): void {
  parts.log.info('voice.stream.end', {
    stream: parts.streamId,
    purpose: end.purpose ?? 'none',
    code: end.code,
    ms: Math.round(parts.clock.nowMs() - end.openedAt),
    unitsIn: end.unitsIn,
    linesSpoken: end.linesSpoken,
  });
}

/** What a hole count says when the page did not tell it, or did not hear the call whole (a phone that slept, a page closed in the call). */
export const NOT_KNOWN = 'not known';

/** Where a call ran: the way it arrived and the processors of the machine. Optional, for a stream that is not told. */
export interface CallWhere {
  readonly way: string;
  readonly cpus: number;
}

/**
 * ONE LINE OF COUNTS at the end of a call that had the machine's voice speak (`call-counts.ts`): gaps, longest gap, first sound, engine,
 * speed, pace, way, processors. Numbers and fixed names only, never a word of the talk or a name or an id. The holes are what the PAGE heard
 * (it counts them as it plays); when it did not say, or did not hear the call whole, each says `not known`, never 0.
 */
export function logCallCounts(
  parts: Pick<StreamParts, 'log' | 'streamId'>,
  counts: CallCounts,
  where: CallWhere | undefined,
): void {
  if (counts.pieces === 0) return;
  parts.log.info('voice.stream.counts', {
    stream: parts.streamId,
    lines: counts.lines,
    pieces: counts.pieces,
    engine: counts.engine,
    speed: counts.speed,
    firstSoundMs: counts.firstSoundMs,
    pace: counts.pace,
    gaps: counts.heard?.gaps ?? NOT_KNOWN,
    longestGapMs: counts.heard?.longestGapMs ?? NOT_KNOWN,
    gapMs: counts.heard?.gapMs ?? NOT_KNOWN,
    pauses: counts.heard?.pauses ?? NOT_KNOWN,
    pauseMs: counts.heard?.pauseMs ?? NOT_KNOWN,
    way: where?.way ?? 'unknown',
    cpus: where?.cpus ?? 0,
  });
}
