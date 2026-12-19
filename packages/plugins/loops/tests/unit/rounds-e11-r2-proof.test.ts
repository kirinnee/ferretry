import { describe, expect, test } from 'bun:test';
import { EVIDENCE_SEEN_BUDGET } from '../../daemon/lib/ruling.ts';
import { HEAD_A } from '../support/rounds-facts.ts';
import { NEED, review, rig, toReviewing } from '../support/rounds-rig.ts';

const LEAD = { kind: 'ferret' as const, ferret: 'fy-lead' };

/** 2000 two-byte characters, distinct per (finding, piece). */
const big = (i: number, j: number): string => `${String(i)}-${String(j)}-${'é'.repeat(1990)}`;

/** The r2 reviewers' probe (GPT blocker 1, confirmed by Opus): one in-bounds submission, then a ruling on the issue. */
describe('r2 probe: a ruling weighs every sibling finding of its issue and stays readable', () => {
  test('25 findings x 5 pieces of 2000 characters on one issue, then a ruling: the run still reads its rulings', async () => {
    const r = await rig();
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    const reviewer = await toReviewing(r, HEAD_A);
    const findings = Array.from({ length: 25 }, (_, i) => ({
      ...NEED,
      issue: 'iss-1',
      text: `case ${String(i)}`,
      file: `f${String(i)}.ts`,
      evidence: Array.from({ length: 5 }, (_, j) => ({ kind: 'test', detail: big(i, j) })),
    }));
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'f-first' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: [NEED] as never },
    );
    const sent = await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'f-big' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: findings as never },
    );
    expect(sent.ok).toBe(true);
    const ruling = await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
    // under the budget, ending in the one marker that says how many pieces were left out
    expect(Buffer.byteLength(JSON.stringify(ruling.evidenceSeen))).toBeLessThanOrEqual(EVIDENCE_SEEN_BUDGET);
    expect(ruling.evidenceSeen.at(-1)).toMatchObject({
      kind: 'code-reading',
      detail: expect.stringMatching(/ more not copied$/),
    });
    // every read of the rulings works (the tick, the judge, `fy round show`)
    expect(await r.rounds.rulings('F12')).toEqual([ruling]);
    expect((await r.rounds.rulingsPage('F12', 0)).rows).toEqual([ruling]);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(4);
    expect(r.fakes.warnings.filter(each => each.includes('too-large'))).toEqual([]);
    // the proof the ruling could not hold is NOT seen, so the round does not pass over it (fail-safe), and it is not stuck either
    expect((await r.round(1))?.state).toBe('closed');
  });
});
