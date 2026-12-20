/** `LoopsApi.judgePassed` (D18): the judge passed exactly this head, under the spec approved now, or the answer is no. */
import { describe, expect, test } from 'bun:test';
import { createLoopsApi } from '../../daemon/lib/api.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';

const HEAD = 'a'.repeat(40);
const PASSED = { state: 'passed', generation: 2 };
const ROUND = { headSha: HEAD, missed: false, specDigest: 'd1' };
const APPROVED = { specApproved: true, specDigest: 'd1' };

const judged = (run: object | undefined, rounds: object[], facts: object | undefined) => {
  const asked: unknown[] = [];
  const passed = judgePassedOn({
    runs: { get: async () => run as never },
    rounds: {
      roundsOf: async (task, generation) => {
        asked.push([task, generation]);
        return rounds as never;
      },
    },
    board: { facts: async () => facts as never },
  });
  return { passed, asked };
};

describe('did the judge pass this task on this commit', () => {
  test('a passed run whose last round is this head, under the approved spec: yes, read from this generation', async () => {
    const { passed, asked } = judged(PASSED, [{ ...ROUND, headSha: 'old' }, ROUND], APPROVED);
    expect(await passed('F1', HEAD)).toBe(true);
    expect(asked).toEqual([['F1', 2]]);
  });

  test('anything else is no', async () => {
    const cases: [object | undefined, object[], object | undefined][] = [
      [undefined, [ROUND], APPROVED],
      [{ ...PASSED, state: 'running' }, [ROUND], APPROVED],
      [PASSED, [], APPROVED],
      [PASSED, [{ ...ROUND, missed: true }], APPROVED],
      [PASSED, [{ ...ROUND, headSha: 'b'.repeat(40) }], APPROVED],
      [PASSED, [{ ...ROUND, specDigest: null }], APPROVED],
      [PASSED, [ROUND], undefined],
      [PASSED, [ROUND], { ...APPROVED, specApproved: false }],
      [PASSED, [ROUND], { ...APPROVED, specDigest: 'rewritten' }],
    ];
    for (const [run, rounds, facts] of cases) expect(await judged(run, rounds, facts).passed('F1', HEAD)).toBe(false);
  });

  test('the port offers it only where the runner is built', () => {
    const service = { list: async () => ({ rows: [], nextCursor: null }), show: async () => undefined };
    const judge = async () => true;
    expect(createLoopsApi(service, {} as never, () => 0, judge).judgePassed).toBe(judge);
    expect(createLoopsApi(service, {} as never, () => 0).judgePassed).toBeUndefined();
  });
});
