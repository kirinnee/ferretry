/** `LoopsApi.judgePassed` (D18): the judge passed exactly this head, under the spec approved now, or the answer is no. */
import { describe, expect, test } from 'bun:test';
import { createLoopsApi } from '../../daemon/lib/api.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';

const HEAD = 'a'.repeat(40);
const PASSED = { state: 'passed', generation: 2 };
const ROUND = { headSha: HEAD, missed: false, specDigest: 'd1' };
const APPROVED = { specApproved: true, specDigest: 'd1' };
/** What the judge recorded in the transaction that ended the round: the head and the spec digest it passed. */
const RECORDED = { message: { type: 'pass', sha: HEAD, spec: 'd1', unverified: 0, pr: null } };

const judged = (
  run: object | undefined,
  rounds: object[],
  facts: object | undefined,
  decision: object | null = RECORDED,
) => {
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
    ledger: { decisionOf: async () => (decision ?? undefined) as never },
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

  test("a run whose recorded decision is not the judge's pass of this head and spec is no, whatever the Board says", async () => {
    const decisions: (object | null)[] = [
      null,
      { message: { type: 'text', text: 'Rounds ended (completed)', note: true, wake: false } },
      { message: { ...RECORDED.message, sha: 'b'.repeat(40) } },
      { message: { ...RECORDED.message, spec: 'another' } },
    ];
    for (const decision of decisions)
      expect(await judged(PASSED, [ROUND], APPROVED, decision).passed('F1', HEAD)).toBe(false);
  });

  test("a run the Board's own Built completed from outside is no pass", async () => {
    expect(await judged({ ...PASSED, state: 'completed' }, [ROUND], APPROVED).passed('F1', HEAD)).toBe(false);
  });

  test('the port offers it only where the runner is built', () => {
    const service = { list: async () => ({ rows: [], nextCursor: null }), show: async () => undefined };
    const judge = async () => true;
    expect(createLoopsApi(service, {} as never, () => 0, judge).judgePassed).toBe(judge);
    expect(createLoopsApi(service, {} as never, () => 0).judgePassed).toBeUndefined();
  });
});
