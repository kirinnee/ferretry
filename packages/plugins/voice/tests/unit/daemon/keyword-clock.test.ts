import { describe, expect, test } from 'bun:test';
import { keywordAgoS } from '../../../daemon/worker/keyword-clock.ts';

/**
 * WHERE THE SPOTTER SAYS A KEYWORD BEGAN, against what the library really returned (the AEC rig, Chrome's real canceller, 2026-12-23).
 *
 * The library's keyword clock is not the stream's: its timestamps count from its own automatic reset (after 1.5 s of blank output, which is
 * most of a reply) while `start_time` stays 0 (sherpa-onnx keyword-spotter-transducer-impl.h: `InitOnlineStream` does not move
 * `start_frame_index_`). A real result for a person's "Stop." said 1 s before the hit, from a stream that had been fed 5.28 s:
 *   { start_time: 0, keyword: 'STOP', timestamps: [1.36, 1.44, 1.56], tokens: [' ST', 'O', 'P'] }
 * read as "began 3.92 s before the end", so the session's `inTurn` refused every hit (19 of 19). Every earlier test made the hit by hand
 * at the port (`agoS: 0.2`), so none read a library result.
 *
 * The estimate: how long before the end of the audio the keyword began = its own token span (last - first, exact: both on the library's
 * clock) + a delay per word, set at that word's MEASURED MINIMUM so an error falls LATE (inside the word), never before the turn.
 * A word without a number takes the smallest, 0.32 s.
 */

/** 39 hits measured on the rig: the word, the audio fed to the stream, the first and last token time, and the TRUE seconds from the word's start to the end of the fed audio. */
const HITS: readonly { keyword: string; fedS: number; first: number; last: number; trueAgoS: number }[] = [
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.64, trueAgoS: 0.88 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.12, last: 1.36, trueAgoS: 0.64 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.56, trueAgoS: 0.98 },
  { keyword: 'WAIT', fedS: 4.96, first: 1.36, last: 1.48, trueAgoS: 0.62 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.28, last: 1.48, trueAgoS: 0.62 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.96 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.12, last: 1.36, trueAgoS: 0.64 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.94 },
  { keyword: 'WAIT', fedS: 5.28, first: 1.4, last: 1.52, trueAgoS: 0.9 },
  { keyword: 'STOP', fedS: 5.28, first: 1.28, last: 1.52, trueAgoS: 1 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.16, last: 1.44, trueAgoS: 0.6 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.56, trueAgoS: 0.94 },
  { keyword: 'WAIT', fedS: 4.96, first: 1.36, last: 1.48, trueAgoS: 0.68 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.16, last: 1.44, trueAgoS: 0.62 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.86 },
  { keyword: 'STOP', fedS: 5.28, first: 1.28, last: 1.52, trueAgoS: 0.94 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.28, last: 1.48, trueAgoS: 0.66 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.86 },
  { keyword: 'WAIT', fedS: 5.28, first: 1.44, last: 1.52, trueAgoS: 0.94 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.12, last: 1.4, trueAgoS: 0.68 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.92 },
  { keyword: 'WAIT', fedS: 4.96, first: 1.36, last: 1.48, trueAgoS: 0.64 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.16, last: 1.44, trueAgoS: 0.62 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.56, trueAgoS: 0.98 },
  { keyword: 'WAIT', fedS: 4.96, first: 1.36, last: 1.48, trueAgoS: 0.62 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.16, last: 1.4, trueAgoS: 0.6 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.8 },
  { keyword: 'WAIT', fedS: 4.96, first: 1.36, last: 1.48, trueAgoS: 0.68 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.2, last: 1.4, trueAgoS: 0.6 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.86 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.28, last: 1.48, trueAgoS: 0.66 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.56, trueAgoS: 0.96 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.16, last: 1.36, trueAgoS: 0.68 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.78 },
  { keyword: 'WAIT', fedS: 4.96, first: 1.36, last: 1.48, trueAgoS: 0.6 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.2, last: 1.44, trueAgoS: 0.64 },
  { keyword: 'STOP', fedS: 5.28, first: 1.36, last: 1.52, trueAgoS: 0.92 },
  { keyword: 'WAIT', fedS: 4.96, first: 1.4, last: 1.48, trueAgoS: 0.64 },
  { keyword: 'HOLD_ON', fedS: 4.96, first: 1.16, last: 1.4, trueAgoS: 0.68 },
];

/** The measured spread (max - min of true start minus token span) per word, plus 0.02 s for the 20 ms windows the truth was read in. */
const SPREAD_S: Record<string, number> = { STOP: 0.22, HOLD_ON: 0.18, WAIT: 0.4 };

const result = (keyword: string, first: number, last: number) => ({
  keyword,
  start_time: 0,
  timestamps: [first, last],
});

describe('where the keyword spotter says a keyword began', () => {
  test('a real "Stop." result, 5.28 s fed, began about 0.8 to 1.0 s before the end, not 3.92 s', () => {
    const real = { start_time: 0, keyword: 'STOP', timestamps: [1.36, 1.44, 1.56] };
    expect(keywordAgoS(real, 5.28)).toBeCloseTo(0.2 + 0.6, 2);
  });

  test('on all 39 measured hits the estimate is never earlier than the word and never later by more than that word spread', () => {
    for (const hit of HITS) {
      const ago = keywordAgoS(result(hit.keyword, hit.first, hit.last), hit.fedS);
      // The estimate is the stream's end minus `ago`: a smaller `ago` is a LATER start (inside the word), a larger one is earlier than the word.
      expect(ago).toBeLessThanOrEqual(hit.trueAgoS + 0.01);
      expect(hit.trueAgoS - ago).toBeLessThanOrEqual(SPREAD_S[hit.keyword] ?? 0.22);
    }
  });

  test('a word without a measured number takes the smallest delay, 0.32 s', () => {
    expect(keywordAgoS(result('CANCEL', 2, 2.2), 6)).toBeCloseTo(0.2 + 0.32, 2);
  });
});
