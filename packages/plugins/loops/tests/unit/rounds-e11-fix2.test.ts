import { describe, expect, test } from 'bun:test';
import type { Finding } from '../../contract/index.ts';
import { EVIDENCE_SEEN_BUDGET, buildRuling } from '../../daemon/lib/ruling.ts';
import { HEAD_A, HEAD_B } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const LEAD = { kind: 'ferret' as const, ferret: 'fy-lead' };
const green = (r: Rig, sha: string): void => {
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha, status: 'pass' }] };
};

/** A piece of `chars` two-byte characters, distinct per (i, j). */
const piece = (i: number, j: number, chars: number, kind: 'test' | 'code-reading' = 'test') => ({
  kind,
  detail: `${String(i)}-${String(j)}-${'é'.repeat(chars)}`,
});

const finding = (id: string, evidence: readonly { kind: 'test' | 'code-reading'; detail: string }[]): Finding => ({
  id,
  issue: 'iss-1',
  reviewer: 'fy-helper',
  lens: 'rules',
  severity: 'high',
  text: id,
  evidence: [...evidence],
  outsideDiff: false,
});

const weight = (list: readonly object[]): number => Buffer.byteLength(JSON.stringify(list));

describe('buildRuling: the sibling proof it copies is bounded', () => {
  const own = finding('own', [
    { kind: 'test', detail: 'own proof' },
    { kind: 'code-reading', detail: 'own reading' },
  ]);

  test('everything that fits is copied: own, given, then the siblings’ PROOF newest first; no marker', () => {
    const ruling = buildRuling({
      finding: own,
      siblings: [
        finding('a', [
          { kind: 'test', detail: 'a1' },
          { kind: 'code-reading', detail: 'a reading' },
        ]),
        finding('b', [{ kind: 'input', detail: 'b1' } as never, { kind: 'test', detail: 'own proof' }]),
      ],
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'scope',
      given: [{ kind: 'rule', detail: 'given' }],
    });
    expect(ruling.evidenceSeen.map(each => each.detail)).toEqual(['own proof', 'own reading', 'given', 'b1', 'a1']);
  });

  test('past the budget the newest proof is copied, the rest is left out, and ONE marker says how many', () => {
    const siblings = Array.from({ length: 10 }, (_, i) =>
      finding(`s${String(i)}`, [piece(i, 0, 2000), piece(i, 1, 2000)]),
    );
    const ruling = buildRuling({ finding: own, siblings, round: 1, ruledBy: 'fy-lead', reason: 'scope' });
    const seen = ruling.evidenceSeen;
    expect(weight(seen)).toBeLessThanOrEqual(EVIDENCE_SEEN_BUDGET);
    const copied = seen.filter(each => each.detail.includes('é'));
    expect(copied.length).toBeGreaterThan(0);
    expect(copied.length).toBeLessThan(20);
    // newest first: the last sibling's last piece is in, the first sibling's first piece is out
    expect(seen).toContainEqual(piece(9, 1, 2000));
    expect(seen).not.toContainEqual(piece(0, 0, 2000));
    expect(seen.at(-1)).toEqual({ kind: 'code-reading', detail: `${String(20 - copied.length)} more not copied` });
    expect(seen.filter(each => each.detail.endsWith('more not copied'))).toHaveLength(1);
  });

  test('the ruling’s own pieces and the given ones are always kept, even when they alone fill the budget', () => {
    const heavy = finding(
      'heavy',
      [0, 1, 2, 3, 4].map(j => piece(0, j, 1900)),
    );
    const given = [0, 1, 2, 3, 4].map(j => piece(1, j, 1900));
    const ruling = buildRuling({
      finding: heavy,
      siblings: [finding('s', [piece(2, 0, 10)])],
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'scope',
      given,
    });
    expect(ruling.evidenceSeen.slice(0, 10)).toEqual([...heavy.evidence, ...given]);
  });
});

/** A reviewer who raised iss-1 (the first NEED), then `count` more findings on it, `pieces` pieces of `chars` characters each. */
const bigIssue = async (count: number, pieces: number, chars: number) => {
  const r = await rig();
  green(r, HEAD_A);
  const reviewer = await toReviewing(r, HEAD_A);
  await r.rounds.submitFindings(
    { caller: reviewer, requestId: 'f-first' },
    { task: 'F12', round: 1, sha: HEAD_A, findings: [NEED] as never },
  );
  for (let from = 0; from < count; from += 25) {
    const batch = Array.from({ length: Math.min(25, count - from) }, (_, k) => ({
      ...NEED,
      issue: 'iss-1',
      text: `case ${String(from + k)}`,
      evidence: Array.from({ length: pieces }, (_, j) => piece(from + k, j, chars)),
    }));
    const sent = await r.rounds.submitFindings(
      { caller: reviewer, requestId: `f-big-${String(from)}` },
      { task: 'F12', round: 1, sha: HEAD_A, findings: batch as never },
    );
    if (!sent.ok) throw new Error(`refused: ${sent.error}`);
  }
  return { r, reviewer };
};

describe('a ruling on an issue with a lot of proof stays readable (r2 blocker)', () => {
  test('200 findings of ~12 KB on one issue: `rule` works, the ruling is under the budget and ends in the marker', async () => {
    const { r } = await bigIssue(199, 5, 1200);
    const ruling = await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
    expect(weight(ruling.evidenceSeen)).toBeLessThanOrEqual(EVIDENCE_SEEN_BUDGET);
    expect(ruling.evidenceSeen.at(-1)?.detail).toMatch(/^\d+ more not copied$/);
    const rulings = await r.rounds.rulings('F12');
    expect(rulings).toEqual([ruling]);
    expect((await r.rounds.rulingsPage('F12', 0)).rows).toEqual([ruling]);
  });

  /**
   * The ruling is written, the head moves (visit 2), the reviewer closes EVERY finding raised so far and raises one more with
   * `proof`; its READY then passes the run only if that proof was weighed by the ruling.
   */
  const reRaised = async (proof: object): Promise<string | undefined> => {
    const { r, reviewer } = await bigIssue(10, 5, 1900);
    await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
    r.fakes.head = { ok: true, value: HEAD_B };
    green(r, HEAD_B);
    await r.ticks(1); // visit 2
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'f-again' },
      {
        task: 'F12',
        round: 1,
        sha: HEAD_B,
        findings: [{ ...NEED, issue: 'iss-1', text: 'again', evidence: [proof] }] as never,
      },
    );
    const ids = Array.from({ length: 11 }, (_, i) => ({
      finding: `fnd-${String(i + 1)}`,
      outcome: 'resolved' as const,
    }));
    await review(r, reviewer, 1, HEAD_B, 'ready', [], ids);
    await r.ticks(3);
    return (await r.run())?.state;
  };

  test('proof the ruling did not copy is NOT seen: raised again it re-opens the issue (fail-safe)', async () => {
    // the first finding's proof is the oldest, so the ruling left it out
    expect(await reRaised(NEED.evidence[0] as object)).toBe('active');
  });

  test('proof the ruling DID copy stays held: the same READY passes the run', async () => {
    expect(await reRaised(piece(8, 4, 1900))).toBe('passed');
  });
});

describe('a CLOSED finding is not a sibling (r2 note 1)', () => {
  test('a test that was fixed, then a ruling on another dispute of the issue, then the test re-raised: it re-opens', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'f-t1' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: [NEED] as never },
    ); // fnd-1: test T1 on iss-1
    r.fakes.head = { ok: true, value: HEAD_B };
    green(r, HEAD_B);
    await r.ticks(1); // visit 2
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'f-t2' },
      {
        task: 'F12',
        round: 1,
        sha: HEAD_B,
        findings: [
          { ...NEED, issue: 'iss-1', text: 'other dispute', evidence: [{ kind: 'test', detail: 'other.test.ts' }] },
        ] as never,
      },
    );
    await review(r, reviewer, 1, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'resolved' }]);
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    const ruling = await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
    expect(ruling.evidenceSeen).toEqual([{ kind: 'test', detail: 'other.test.ts' }]);
    // the fixed test regresses and is raised again with the same words
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'f-t1-again' },
      { task: 'F12', round: 1, sha: HEAD_B, findings: [{ ...NEED, issue: 'iss-1', text: 'regressed' }] as never },
    );
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
  });
});
