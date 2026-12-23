/**
 * WHERE A SPOTTED KEYWORD BEGAN, in the audio the worker has fed its stream: how long before the end of that audio (seconds).
 * Today's reading of the library's result; see `tests/unit/daemon/keyword-clock.test.ts` for what it must get right.
 */
export interface KeywordResultJson {
  readonly keyword?: string;
  readonly start_time?: number;
  readonly timestamps?: readonly number[];
}

export function keywordAgoS(result: KeywordResultJson, fedS: number): number {
  const onsetS = (result.start_time ?? 0) + (result.timestamps?.[0] ?? 0);
  return Math.max(0, fedS - onsetS);
}
