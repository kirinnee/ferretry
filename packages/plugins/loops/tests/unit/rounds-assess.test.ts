import { describe, expect, test } from 'bun:test';
import { evaluateBreaker, type Finding, type Ruling, readMakeSpec } from '../../contract/index.ts';
import {
  type CheckResult,
  dampenRounds,
  gatherChecks,
  goalProofs,
  type JudgementInput,
  judgeRound,
  latestPerName,
  needsLedger,
  type RoundFindings,
  performanceOf,
  reviewPlanOf,
  unsettledChecks,
} from '../../daemon/lib/rounds/assess.ts';
import { HEAD_A, HEAD_B, SPEC, facts } from '../support/rounds-facts.ts';

const parsed = readMakeSpec(SPEC);
if (!parsed.ok) throw new Error('the fixture spec must read');
const spec = parsed.value;

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'fnd-1',
  issue: 'iss-1',
  reviewer: 'fy-r1',
  lens: 'rules',
  severity: 'high',
  text: 'a blank name writes a row',
  evidence: [{ kind: 'test', detail: 'blank.test.ts: writes a row' }],
  outsideDiff: false,
  ...over,
});

/** The judge over the rounds' findings, through the needs ledger it reads (`closed`: the finding ids a later visit addressed). */
const judgeOf = (
  input: Omit<JudgementInput, 'ledger' | 'missedRounds'> & {
    readonly rounds: readonly RoundFindings[];
    readonly rulings?: readonly Ruling[];
    readonly rankedParams?: readonly string[] | undefined;
    readonly closed?: ReadonlySet<string>;
  },
) => {
  const { rounds, rulings = [], rankedParams, closed = new Set<string>(), ...rest } = input;
  return judgeRound({
    ...rest,
    ledger: needsLedger({ rounds, rulings, rankedParams, closed }),
    missedRounds: rounds.filter(round => round.missed).length,
  });
};

const pass = (name: string, sha = HEAD_A): CheckResult => ({ name, sha, status: 'pass' });
const READY = {
  kind: 'ready' as const,
  required: ['local:bun test packages/x', 'ci:lint'],
  checks: [pass('local:bun test packages/x'), pass('ci:lint')],
  notes: [],
};

describe('who reviews', () => {
  test('risk outranks size: a small low-risk task gets one reviewer, a medium one two', () => {
    const one = reviewPlanOf(facts());
    const two = reviewPlanOf(facts({ size: 'medium' }));
    const risky = reviewPlanOf(facts({ risk: 'high' }));
    expect(one.ok && one.value.reviewers).toBe(1);
    expect(two.ok && two.value.reviewers).toBe(2);
    expect(risky.ok && risky.value.reviewers).toBe(2);
  });

  test('the triage tags widen the lenses, and a ranked performance parameter adds the performance lens', () => {
    const plan = reviewPlanOf(
      facts({ reviewTags: ['security'], performance: { params: ['latency'], mode: 'absolute' } }),
    );
    expect(plan.ok && plan.value.lenses).toEqual(['spec-fit', 'rules', 'edge-cases', 'security', 'performance']);
    expect(plan.ok && plan.value.performance?.ranked).toEqual(['latency']);
  });

  test('a blank ranked parameter is refused, not guessed at', () => {
    expect(performanceOf(facts({ performance: { params: ['  '], mode: 'felt' } })).ok).toBe(false);
    expect(reviewPlanOf(facts({ performance: { params: [''], mode: 'felt' } })).ok).toBe(false);
  });

  test('a task with no triage record is refused', () => {
    expect(reviewPlanOf(facts({ size: undefined })).ok).toBe(false);
  });
});

describe('what the checks say', () => {
  test('required checks are branch protection plus the spec names', () => {
    const verdict = gatherChecks({
      spec,
      head: HEAD_A,
      local: [pass('local:bun test packages/x')],
      protection: { kind: 'required', names: ['build', 'lint'] },
      ci: { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] },
    });
    expect(verdict.kind).toBe('ready');
    if (verdict.kind !== 'ready') return;
    expect([...verdict.required].sort()).toEqual(['ci:build', 'ci:lint', 'local:bun test packages/x']);
    // `build` is required and has not reported: it is unsettled, never a pass
    expect(unsettledChecks(verdict, HEAD_A)).toEqual(['ci:build']);
  });

  test('a protection read or a CI read that did not answer waits: never an empty set', () => {
    const waitingOnProtection = gatherChecks({
      spec,
      head: HEAD_A,
      local: [],
      protection: { kind: 'unknown', why: 'timeout' },
      ci: { kind: 'read', checks: [] },
    });
    const waitingOnCi = gatherChecks({
      spec,
      head: HEAD_A,
      local: [],
      protection: { kind: 'unprotected' },
      ci: { kind: 'unknown', why: 'a page was cut' },
    });
    expect(waitingOnProtection.kind).toBe('wait');
    expect(waitingOnCi.kind).toBe('wait');
  });

  test('unprotected and unreadable fall back to the spec names, and unreadable says so', () => {
    const unreadable = gatherChecks({
      spec,
      head: HEAD_A,
      local: [],
      protection: { kind: 'unreadable', why: '403' },
      ci: { kind: 'read', checks: [] },
    });
    expect(unreadable.kind === 'ready' && unreadable.notes[0]).toContain('judged on the spec');
    const none = gatherChecks({ spec, head: HEAD_A, local: [], protection: { kind: 'unprotected' }, ci: undefined });
    expect(none.kind === 'ready' && none.required.length).toBe(2);
  });

  test('a pending required check is unsettled; a failed one is settled (the judge will say it is red)', () => {
    const verdict = gatherChecks({
      spec,
      head: HEAD_A,
      local: [pass('local:bun test packages/x')],
      protection: undefined,
      ci: { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pending' }] },
    });
    if (verdict.kind !== 'ready') throw new Error('ready expected');
    expect(unsettledChecks(verdict, HEAD_A)).toEqual(['ci:lint']);
    expect(
      unsettledChecks(
        { ...verdict, checks: [pass('local:bun test packages/x'), { name: 'ci:lint', sha: HEAD_A, status: 'fail' }] },
        HEAD_A,
      ),
    ).toEqual([]);
  });

  test('a goal is proved on the head only when every check naming it passed on the head', () => {
    expect(goalProofs(spec, READY.checks, HEAD_A)).toEqual([
      { id: 'G1', provedOn: HEAD_A },
      { id: 'G2', provedOn: HEAD_A },
    ]);
    // a green check on an older commit proves nothing about this one
    expect(
      goalProofs(spec, [pass('local:bun test packages/x', HEAD_B), pass('ci:lint')], HEAD_A)[0]?.provedOn,
    ).toBeNull();
    expect(goalProofs(spec, [{ name: 'ci:lint', sha: HEAD_A, status: 'fail' }], HEAD_A)[1]?.provedOn).toBeNull();
  });
});

describe('the findings the dampener leaves', () => {
  test('a missed round holds no needs and is not a round', () => {
    const rounds = dampenRounds(
      [
        { n: 1, findings: [finding()], missed: false },
        { n: 2, findings: [], missed: true },
        { n: 3, findings: [finding({ id: 'fnd-9' })], missed: false },
      ],
      [],
      undefined,
    );
    expect(rounds.map(round => round.n)).toEqual([1, 3]);
  });

  test('findings are dampened in id order whatever order they arrived in', () => {
    const a = finding({ id: 'fnd-2', file: 'x.ts', line: 4, evidence: [{ kind: 'test', detail: 'one' }] });
    const b = finding({
      id: 'fnd-1',
      file: 'x.ts',
      line: 4,
      evidence: [{ kind: 'test', detail: 'two' }],
      reviewer: 'fy-r2',
    });
    const forward = dampenRounds([{ n: 1, findings: [a, b], missed: false }], [], undefined);
    const backward = dampenRounds([{ n: 1, findings: [b, a], missed: false }], [], undefined);
    expect(forward).toEqual(backward);
  });

  test('a ruling made before a round applies to it; one made in the last round applies at once', () => {
    const ruling = {
      finding: finding(),
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'not a bug',
      evidenceSeen: finding().evidence,
    };
    const second = dampenRounds(
      [
        { n: 1, findings: [finding()], missed: false },
        { n: 2, findings: [finding({ id: 'fnd-2' })], missed: false },
      ],
      [ruling],
      undefined,
    );
    expect(second[1]?.needs).toEqual([]);
    expect(second[0]?.needs.length).toBe(1);
    const same = dampenRounds([{ n: 1, findings: [finding()], missed: false }], [ruling], undefined);
    expect(same[0]?.needs).toEqual([]);
  });
});

describe('CI names are carried exactly (finding 11)', () => {
  const read = (checks: readonly CheckResult[], names: readonly string[] = ['lint']) =>
    gatherChecks({
      spec,
      head: HEAD_A,
      local: [pass('local:bun test packages/x')],
      protection: { kind: 'required', names },
      ci: { kind: 'read', checks: checks.map(c => ({ name: c.name, sha: c.sha, status: c.status })) },
    });
  const ci = (name: string, status: CheckResult['status'], sha = HEAD_A): CheckResult => ({ name, sha, status });

  test('a green required `lint` and an unrelated failing `lint ` judge without throwing, and the failure does not block', () => {
    const verdict = read([ci('lint', 'pass'), ci('lint ', 'fail')]);
    if (verdict.kind !== 'ready') throw new Error('ready expected');
    expect(verdict.checks.map(c => c.name)).toEqual(['local:bun test packages/x', 'ci:lint', 'ci:lint ']);
    const judged = judgeOf({
      head: HEAD_A,
      spec,
      checks: verdict,
      rounds: [{ n: 1, findings: [], missed: false }],
      rulings: [],
      rankedParams: undefined,
      expectedReviewers: ['fy-r1'],
      verdicts: [{ reviewer: 'fy-r1', sha: HEAD_A, verdict: 'ready' }],
      deadlineMs: undefined,
      nowMs: 1,
    });
    expect(judged.outcome).toEqual({ outcome: 'pass' });
  });

  test('a REQUIRED `lint ` (branch protection) is its own name: a green `lint` does not satisfy it', () => {
    const verdict = read([ci('lint', 'pass')], ['lint ']);
    if (verdict.kind !== 'ready') throw new Error('ready expected');
    expect(verdict.required).toContain('ci:lint ');
    expect(unsettledChecks(verdict, HEAD_A)).toEqual(['ci:lint ']);
  });

  test('two results of one exact name on one sha resolve to the latest completed one, never a throw', () => {
    expect(latestPerName([ci('x', 'fail'), ci('x', 'pass')])).toEqual([ci('x', 'pass')]);
    expect(latestPerName([ci('x', 'pass'), ci('x', 'fail')])).toEqual([ci('x', 'fail')]);
    // pending never replaces a completed result, and a completed one replaces pending
    expect(latestPerName([ci('x', 'pass'), ci('x', 'pending')])).toEqual([ci('x', 'pass')]);
    expect(latestPerName([ci('x', 'pending'), ci('x', 'fail')])).toEqual([ci('x', 'fail')]);
    expect(latestPerName([ci('x', 'pending'), ci('x', 'pending')])).toEqual([ci('x', 'pending')]);
    // another sha or another exact name is another result
    expect(latestPerName([ci('x', 'pass', HEAD_B), ci('x', 'fail'), ci('x ', 'fail')]).length).toBe(3);
  });

  test('a duplicated local-and-CI result reaches the judge collapsed, so the judge never throws', () => {
    const doubled: Extract<ReturnType<typeof gatherChecks>, { kind: 'ready' }> = {
      ...READY,
      checks: [...READY.checks, { name: 'ci:lint', sha: HEAD_A, status: 'fail' }, pass('ci:lint')],
    };
    const judged = judgeOf({
      head: HEAD_A,
      spec,
      checks: doubled,
      rounds: [{ n: 1, findings: [], missed: false }],
      rulings: [],
      rankedParams: undefined,
      expectedReviewers: ['fy-r1'],
      verdicts: [{ reviewer: 'fy-r1', sha: HEAD_A, verdict: 'ready' }],
      deadlineMs: undefined,
      nowMs: 1,
    });
    expect(judged.outcome).toEqual({ outcome: 'pass' });
    expect(unsettledChecks({ ...doubled, checks: [...doubled.checks, ci('ci:lint', 'pending')] }, HEAD_A)).toEqual([]);
  });
});

describe('the judgement', () => {
  const base = {
    head: HEAD_A,
    spec,
    checks: READY,
    rulings: [],
    rankedParams: undefined,
    expectedReviewers: ['fy-r1'],
    deadlineMs: undefined,
    nowMs: 1,
  };
  const ready = { reviewer: 'fy-r1', sha: HEAD_A, verdict: 'ready' as const };

  test('a verifier still pending gives no pass and never lets auto-merge be armed', () => {
    const judged = judgeOf({
      ...base,
      rounds: [{ n: 1, findings: [], missed: false }],
      verdicts: [ready],
      pendingReviewers: ['verifier:fnd-1'],
    });
    expect(judged.outcome.outcome).not.toBe('pass');
    expect(judged.mayArmAutoMerge).toBe(false);
    const clear = judgeOf({ ...base, rounds: [{ n: 1, findings: [], missed: false }], verdicts: [ready] });
    expect(clear.outcome).toEqual({ outcome: 'pass' });
    expect(clear.mayArmAutoMerge).toBe(true);
  });

  test('a clean round with a ready verdict on the head passes', () => {
    const judged = judgeOf({ ...base, rounds: [{ n: 1, findings: [], missed: false }], verdicts: [ready] });
    expect(judged.outcome).toEqual({ outcome: 'pass' });
  });

  test('a lone need blocks even when the only reviewer said ready', () => {
    const judged = judgeOf({ ...base, rounds: [{ n: 1, findings: [finding()], missed: false }], verdicts: [ready] });
    expect(judged.outcome.outcome).toBe('another-round');
    expect(judged.needs.length).toBe(1);
  });

  test('a verdict on an older commit is void: a push after the verdict does not pass', () => {
    const judged = judgeOf({
      ...base,
      rounds: [{ n: 1, findings: [], missed: false }],
      verdicts: [{ ...ready, sha: HEAD_B }],
    });
    expect(judged.outcome.outcome).toBe('another-round');
  });

  test('a need in round 4 counts as much as one in round 1', () => {
    const rounds = [1, 2, 3, 4].map(n => ({
      n,
      findings: n === 4 ? [finding({ id: 'fnd-4', issue: 'iss-9' })] : [],
      missed: false,
    }));
    const judged = judgeOf({ ...base, rounds, verdicts: [ready] });
    expect(judged.outcome.outcome).toBe('another-round');
    expect(judged.needs.map(need => need.issue)).toEqual(['iss-9']);
  });

  test('the same need open three rounds running trips the breaker, and a red required check blocks a pass', () => {
    const same = [1, 2, 3].map(n => ({ n, findings: [finding({ id: `fnd-${String(n)}` })], missed: false }));
    expect(judgeOf({ ...base, rounds: same, verdicts: [ready] }).outcome.outcome).toBe('stop');
    const red = {
      ...READY,
      checks: [pass('local:bun test packages/x'), { name: 'lint', sha: HEAD_A, status: 'fail' as const }],
    };
    expect(
      judgeOf({ ...base, checks: red, rounds: [{ n: 1, findings: [], missed: false }], verdicts: [ready] }).outcome
        .outcome,
    ).toBe('another-round');
  });

  test('a passed deadline stops even a clean round, and a missed round does not count against the cap', () => {
    const late = judgeOf({
      ...base,
      deadlineMs: 0,
      nowMs: 5,
      rounds: [{ n: 1, findings: [], missed: false }],
      verdicts: [ready],
    });
    expect(late.outcome.outcome).toBe('stop');
    const rounds = [1, 2, 3, 4, 5].map(n => ({ n, findings: [], missed: n < 5 && n !== 1 }));
    // four missed rounds trip `missed-rounds` but never `round-cap`
    const trip = judgeOf({ ...base, rounds, verdicts: [ready] });
    expect(trip.trip?.reasons).toContain('missed-rounds');
    expect(trip.trip?.reasons).not.toContain('round-cap');
  });
});

describe('the needs ledger', () => {
  const none = new Set<string>();
  const ledger = (
    rounds: readonly RoundFindings[],
    closed: ReadonlySet<string> = none,
    rulings: readonly Ruling[] = [],
  ) => needsLedger({ rounds, rulings, rankedParams: undefined, closed });

  test('an issue that was a need and was closed comes back called low with a failing test: it is open again, not lost', () => {
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1', issue: 'iss-1', severity: 'medium' })], missed: false },
      { n: 2, findings: [finding({ id: 'fnd-2', issue: 'iss-1', severity: 'low' })], missed: false },
    ];
    expect(ledger(rounds, new Set(['fnd-1'])).open.map(need => need.id)).toEqual(['fnd-2']);
  });

  test('the same issue called low that never was a need is a small note, not open', () => {
    const rounds = [{ n: 1, findings: [finding({ id: 'fnd-1', issue: 'iss-1', severity: 'low' })], missed: false }];
    const result = ledger(rounds);
    expect(result.open).toEqual([]);
    expect(result.rounds[0]?.notes.map(note => note.id)).toEqual(['fnd-1']);
  });

  test('a need is open whatever round, head or visit raised it, until a verdict addressed it', () => {
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1', issue: 'iss-1' })], missed: false },
      { n: 2, findings: [finding({ id: 'fnd-2', issue: 'iss-2', text: 'another' })], missed: false },
      { n: 3, findings: [], missed: false },
    ];
    expect(ledger(rounds).open.map(need => need.id)).toEqual(['fnd-1', 'fnd-2']);
    expect(ledger(rounds, new Set(['fnd-1'])).open.map(need => need.id)).toEqual(['fnd-2']);
    expect(ledger(rounds, new Set(['fnd-1', 'fnd-2'])).open).toEqual([]);
  });

  /** The breaker over the ledger's rounds, as the judge hands them. */
  const tripOf = (closed: ReadonlySet<string>, rounds: readonly RoundFindings[]) =>
    evaluateBreaker({
      rounds: ledger(rounds, closed).rounds.map(round => [...round.needs]),
      roundCap: 5,
      missedRounds: 0,
      nowMs: 0,
    });
  const sibling = (n: number): RoundFindings => ({
    n,
    findings: [
      finding({
        id: `fnd-${String(n)}`,
        text: `case ${String(n)} of the same problem`,
        evidence: [{ kind: 'test', detail: `${String(n)}.test.ts fails` }],
      }),
    ],
    missed: false,
  });

  test('closures decide only what is open: a resolved case that comes back as the next case still trips repeat-need (r5 opus)', () => {
    const rounds = [sibling(1), sibling(2), sibling(3)];
    // control: nothing addressed
    expect(tripOf(none, rounds)?.reasons).toContain('repeat-need');
    // each round's reviewer resolved the named case and re-raised the next: the history is not wiped
    const closed = new Set(['fnd-1', 'fnd-2']);
    expect(tripOf(closed, rounds)?.reasons).toContain('repeat-need');
    // and only the last case is open
    expect(ledger(rounds, closed).open.map(need => need.id)).toEqual(['fnd-3']);
  });

  test('the same needs open across three rounds trip same-needs-open however many of them were closed on the way (r5 opus twin)', () => {
    const two = (n: number): RoundFindings => ({
      n,
      findings: [
        finding({ id: `fnd-${String(n)}a`, issue: 'iss-1', text: `one ${String(n)}` }),
        finding({ id: `fnd-${String(n)}b`, issue: 'iss-2', text: `two ${String(n)}` }),
      ],
      missed: false,
    });
    const rounds = [two(1), two(2), two(3)];
    const closed = new Set(['fnd-1a', 'fnd-1b', 'fnd-2a', 'fnd-2b']);
    expect(tripOf(closed, rounds)?.reasons).toEqual(['same-needs-open', 'repeat-need']);
    expect(ledger(rounds, closed).open.map(need => need.id)).toEqual(['fnd-3a', 'fnd-3b']);
    // a different set each round never trips it
    const moving = [sibling(1), { ...sibling(2), findings: [finding({ id: 'fnd-2', issue: 'iss-2', text: 'x' })] }];
    expect(tripOf(new Set(['fnd-1']), moving)).toBeNull();
  });

  test('a note is never in the ledger, and a missed round’s needs still are', () => {
    const note = finding({ id: 'fnd-5', issue: 'iss-5', evidence: [{ kind: 'code-reading', detail: 'looks off' }] });
    const rounds = [
      { n: 1, findings: [finding(), note], missed: true },
      { n: 2, findings: [], missed: false },
    ];
    expect(ledger(rounds).open.map(need => need.id)).toEqual(['fnd-1']);
  });

  test('the judge and the breaker read it: the last round’s needs ARE the ledger, an earlier round keeps its own', () => {
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1', issue: 'iss-1' })], missed: false },
      { n: 2, findings: [], missed: false },
    ];
    const read = ledger(rounds);
    expect(read.rounds.map(round => round.needs.map(need => need.id))).toEqual([['fnd-1'], ['fnd-1']]);
    expect(ledger([]).rounds).toEqual([]);
    expect(ledger([]).open).toEqual([]);
  });

  test('a ruling made in the round of a need, or after it, holds it; a need raised after the ruling is the dampener’s', () => {
    const ruling = {
      finding: finding(),
      round: 2,
      ruledBy: 'fy-lead',
      reason: 'fine',
      evidenceSeen: finding().evidence,
    };
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1' })], missed: false },
      { n: 2, findings: [finding({ id: 'fnd-2' })], missed: false },
      { n: 3, findings: [finding({ id: 'fnd-3', evidence: [{ kind: 'input', detail: 'new proof' }] })], missed: false },
    ];
    // rounds 1 and 2 are held by the ruling of round 2; round 3 brought new proof, so it is open again
    expect(ledger(rounds, none, [ruling]).open.map(need => need.id)).toEqual(['fnd-3']);
  });

  test('two reviewers’ copies of one problem are one need', () => {
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1' }), finding({ id: 'fnd-2', reviewer: 'fy-r2' })], missed: false },
    ];
    expect(ledger(rounds).open.map(need => need.id)).toEqual(['fnd-1']);
  });
});
