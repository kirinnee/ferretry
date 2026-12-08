import { describe, test } from 'bun:test';
import should from 'should';
import { DEFAULT_LOOPS_LIMITS, LoopsLimitsSchema } from '../../../contract/index.ts';

describe('loops.yaml limits', () => {
  test('an empty file is the owner-question defaults', () => {
    should(LoopsLimitsSchema.parse({})).eql(DEFAULT_LOOPS_LIMITS);
    should(DEFAULT_LOOPS_LIMITS).eql({
      concurrentRuns: 4,
      startsPerMinute: 2,
      runsPerDay: 100,
      usdPerDay: 20,
      queueMax: 50,
      perLoop: { usdPerDay: 5, runsPerDay: 8, usdPerRun: 3 },
    });
  });

  test('a value is read, an unknown key or a non-positive number is refused', () => {
    should(LoopsLimitsSchema.parse({ concurrentRuns: 8 }).concurrentRuns).equal(8);
    should(LoopsLimitsSchema.safeParse({ concurrentRuns: 0 }).success).equal(false);
    should(LoopsLimitsSchema.safeParse({ nope: 1 }).success).equal(false);
    should(LoopsLimitsSchema.safeParse({ perLoop: { nope: 1 } }).success).equal(false);
    should(LoopsLimitsSchema.safeParse({ perLoop: { usdPerRun: 0 } }).success).equal(false);
    should(LoopsLimitsSchema.parse({ perLoop: { usdPerRun: 1.5 } }).perLoop.usdPerRun).equal(1.5);
  });
});
