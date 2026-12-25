/** `LoopsApi.judgePassed` (D18): the judge passed exactly this head, under the spec approved now, or the answer is no. */
import { describe, expect, test } from 'bun:test';
import { createLoopsApi } from '../../daemon/lib/api.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';
import { SPEC } from '../support/rounds-facts.ts';

const HEAD = 'a'.repeat(40);
const PASSED = { state: 'passed', generation: 2, project: 'app', config: {} };
/** A run of the loop that pushes nothing: its pass was given before GitHub saw the commit. */
const UNPUSHED = { ...PASSED, config: { loop: 'rebuild' } };
const PULL = { repo: 'acme/app', base: 'main' };
const ROUND = { headSha: HEAD, missed: false, specDigest: 'd1' };
const APPROVED = { specApproved: true, specDigest: 'd1', specMarkdown: SPEC };
/** What the judge recorded in the transaction that ended the round: the head and the spec digest it passed. */
const RECORDED = { message: { type: 'pass', sha: HEAD, spec: 'd1', unverified: 0, pr: null } };

const judged = (
  run: object | undefined,
  rounds: object[],
  facts: object | undefined,
  decision: object | null = RECORDED,
  /** What GitHub says of the check the plan names (`lint`); absent: it was never asked for. */
  lint?: 'pass' | 'fail' | 'pending',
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
    ci: {
      checksOn: async () => {
        if (lint === undefined) throw new Error('nobody should ask GitHub');
        return { kind: 'read', checks: [{ name: 'lint', sha: HEAD, status: lint }] } as never;
      },
      required: async () => ({ kind: 'unprotected' }),
    },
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

  test("a loop's pass counts for a merge once GitHub's checks are green on the commit too, and never without the pull request", async () => {
    const passed = (lint: 'pass' | 'fail' | 'pending') => judged(UNPUSHED, [ROUND], APPROVED, RECORDED, lint).passed;
    expect(await passed('pass')('F1', HEAD, PULL)).toBe(true);
    expect(await passed('pending')('F1', HEAD, PULL)).toBe(false);
    expect(await passed('fail')('F1', HEAD, PULL)).toBe(false);
    expect(await passed('pass')('F1', HEAD)).toBe(false);
    const unread = judged(UNPUSHED, [ROUND], { ...APPROVED, specMarkdown: 'no plan' }, RECORDED, 'pass').passed;
    expect(await unread('F1', HEAD, PULL)).toBe(false);
  });

  test('the port offers it only where the runner is built', () => {
    const service = { list: async () => ({ rows: [], nextCursor: null }), show: async () => undefined };
    const judge = async () => true;
    expect(createLoopsApi(service, {} as never, () => 0, judge).judgePassed).toBe(judge);
    expect(createLoopsApi(service, {} as never, () => 0).judgePassed).toBeUndefined();
  });
});
