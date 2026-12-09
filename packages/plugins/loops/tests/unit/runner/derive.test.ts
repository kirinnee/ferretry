import { describe, test } from 'bun:test';
import should from 'should';
import { derive } from '../../../daemon/runner/derive.ts';
import { MINUTE, NOW, runView } from '../../support/runner-fixtures.ts';

const ended = (overrides: Parameters<typeof runView>[0]) =>
  runView({ state: 'done', outcome: 'changed', endedAt: NOW - MINUTE, ...overrides });

describe('derive', () => {
  test('a continuing loop has one head per key: its newest round, unless a run of that key is still open', () => {
    const rounds = [
      ended({ runId: 'L1:r1', round: 1 }),
      ended({ runId: 'L1:r2', round: 2, seq: 2 }),
      ended({ runId: 'L1:r3', triggerKey: 'pr:9', seq: 3 }),
    ];
    should(
      derive(rounds, [], true)
        .heads.map(run => run.runId)
        .sort(),
    ).eql(['L1:r2', 'L1:r3']);
    should(derive(rounds, [runView({ runId: 'L1:r4', seq: 4, round: 3 })], true).heads.map(run => run.runId)).eql([
      'L1:r3',
    ]);
    should(derive(rounds, [], false).heads).eql([]);
  });

  test('a later attempt of the same round wins over its earlier attempt', () => {
    const attempts = [
      ended({ runId: 'L1:r1', attempt: 1, seq: 1 }),
      ended({ runId: 'L1:r1.2', attempt: 2, seq: 2 }),
      ended({ runId: 'L1:r1.3', attempt: 3, seq: 3 }),
    ];
    should(derive(attempts, [], true).heads.map(run => run.runId)).eql(['L1:r1.3']);
    should(derive([attempts[2] as never, attempts[0] as never], [], true).heads.map(run => run.runId)).eql(['L1:r1.3']);
  });

  test('a dead worker waits for a decision until the runner marks it or a retry is open', () => {
    const dead = ended({ runId: 'L1:r1', state: 'failed', outcome: null, reasonClass: 'dead-worker' });
    should(derive([dead], [], true).deadHeads).eql([dead]);
    should(derive([{ ...dead, mark: 'retried' }], [], true).deadHeads).eql([]);
    should(derive([dead], [runView({ runId: 'L1:r1.2', attempt: 2 })], true).deadHeads).eql([]);
    const recovered = ended({ runId: 'L1:r1.2', attempt: 2, seq: 2 });
    should(derive([dead, recovered], [], true).deadHeads).eql([]);
  });

  test('the streak counts dead workers newest first, ignores skipped runs, and starts again after a halt', () => {
    const dead = (id: string, seq: number, at: number, mark: 'halted' | null = null) =>
      ended({
        runId: id,
        seq,
        state: 'failed',
        outcome: null,
        reasonClass: 'dead-worker',
        endedAt: NOW - at * MINUTE,
        mark,
      });
    const skipped = ended({
      runId: 'L1:r9',
      seq: 9,
      state: 'skipped',
      outcome: null,
      reasonClass: 'superseded',
      endedAt: NOW,
    });
    should(derive([dead('L1:r1', 1, 5), dead('L1:r1.2', 2, 4)], [], true).deadStreak).equal(2);
    should(derive([dead('L1:r1', 1, 5), skipped, dead('L1:r1.2', 2, 4)], [], true).deadStreak).equal(2);
    should(
      derive(
        [dead('L1:r1', 1, 5), ended({ runId: 'L1:r2', seq: 3, endedAt: NOW - 3 * MINUTE }), dead('L1:r3', 4, 2)],
        [],
        true,
      ).deadStreak,
    ).equal(1);
    should(
      derive([dead('L1:r1', 1, 5), dead('L1:r1.2', 2, 4, 'halted'), dead('L1:r2', 3, 3)], [], true).deadStreak,
    ).equal(1);
    should(derive([], [], true).deadStreak).equal(0);
    // equal end times fall back to the sequence
    should(derive([dead('L1:r1', 1, 5), dead('L1:r2', 2, 5)], [], true).deadStreak).equal(2);
  });
});
