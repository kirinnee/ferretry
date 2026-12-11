import type { StreamParts } from './session.ts';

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
