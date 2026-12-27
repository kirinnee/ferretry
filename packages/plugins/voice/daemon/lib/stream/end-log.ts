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

/** Where a call ran: the way it arrived and the processors of the machine. Optional, for a stream that is not told. */
export interface CallWhere {
  readonly way: string;
  readonly cpus: number;
}

/**
 * ONE LINE OF COUNTS at the end of a call that had the machine's voice speak (`call-counts.ts`): gaps, longest gap, first sound, engine,
 * speed, way, processors. Numbers and fixed names only, never a word of the talk or a name.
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
    gaps: counts.gaps,
    longestGapMs: counts.longestGapMs,
    gapMs: counts.gapMs,
    pauses: counts.pauses,
    pauseMs: counts.pauseMs,
    way: where?.way ?? 'unknown',
    cpus: where?.cpus ?? 0,
  });
}
