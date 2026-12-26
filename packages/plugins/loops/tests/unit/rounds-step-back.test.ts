import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { type Finding, type Ruling, readMakeSpec } from '../../contract/index.ts';
import { designReviewerPrompt } from '../../daemon/lib/rounds/prompts.ts';
import {
  type CheckResult,
  digestOf,
  judgeRound,
  needsLedger,
  type RoundFindings,
} from '../../daemon/lib/rounds/assess.ts';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundsService } from '../../daemon/lib/rounds-service.ts';
import { facts, HEAD_A, HEAD_B, HEAD_C, pr, SPEC } from '../support/rounds-facts.ts';
import { failingLaunches, NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const HEAD_D = 'd'.repeat(40);
const INVARIANT = 'every write goes through the one validated door';

const needIn = (file: string, text: string) => ({ ...NEED, file, text });
const green = (r: Rig, sha: string): void => {
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha, status: 'pass' }] };
};

/** The verbs a ferret reaches over HTTP, over the same store the runner reads. */
const verbs = (r: Rig) =>
  new RoundsService({
    nowMs: () => r.fakes.now,
    store: r.rounds,
    authority: new RoundAuthority({
      roleOf: (task, round, ferret) => r.rounds.roleOf(task, round, ferret),
      parentOf: async () => 'fy-lead',
      issueOf: (task, finding) => r.rounds.findingIssue(task, finding),
    }),
  });

/**
 * One CHANGES round: the round's reviewer addresses the previous round's need as fixed (so it is closed, like a real fix) and raises
 * ONE new need in `file`; the round is judged (reviewing -> judging -> judged).
 */
async function changes(r: Rig, n: number, head: string, file: string, fixed?: string): Promise<void> {
  green(r, head);
  const reviewer = await toReviewing(r, head, n);
  await review(
    r,
    reviewer,
    n,
    head,
    'blocked',
    [needIn(file, `a problem in ${file}`)],
    fixed === undefined ? [] : [{ finding: fixed, outcome: 'resolved' }],
  );
  await r.ticks(2);
}

/** Three CHANGES rounds, each in a new file and each closing the one before: the judge steps back. */
async function toStepBack(roleMs?: number): Promise<Rig> {
  const r = await rig(
    undefined,
    roleMs === undefined
      ? undefined
      : fakes => {
          fakes.roleMs = roleMs;
        },
  );
  await changes(r, 1, HEAD_A, 'src/a.ts');
  await changes(r, 2, HEAD_B, 'src/b.ts', 'fnd-1');
  await changes(r, 3, HEAD_C, 'src/c.ts', 'fnd-2');
  return r;
}

const DESIGN = { decision: 'redesign' as const, invariant: INVARIANT, why: 'three rounds, three different doors' };

describe('the step back, through the runner', () => {
  test('the 3rd CHANGES verdict in a new code path starts a design review instead of fix round 4', async () => {
    const r = await toStepBack();
    expect((await r.round(3))?.state).toBe('designing');
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.started.some(each => each.requestId === 'round:F12:4:fixer')).toBe(false);
    await r.ticks(1);
    const started = r.fakes.started.find(each => each.requestId === 'round:F12:3:design');
    expect(started?.runtime).toBe('codex-review');
    expect((await r.rounds.roles('F12', 3)).map(role => role.role).sort()).toEqual([
      'design-reviewer',
      'fixer',
      'reviewer',
    ]);
    // The input is the whole change and EVERY round's findings, quoted as data; the answer goes through one verb.
    expect(started?.prompt).toContain('a problem in src/a.ts');
    expect(started?.prompt).toContain('a problem in src/b.ts');
    expect(started?.prompt).toContain('a problem in src/c.ts');
    expect(started?.prompt).toContain('fy round design F12 --decision');
    expect((await r.rounds.designs.of('F12', 1))?.round).toBe(3);
  });

  test('the answer closes the round, tells the card once, and briefs the next fixer and every later reviewer', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    const answered = await verbs(r).submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN);
    expect(answered).toEqual({ task: 'F12', round: 3, decision: 'redesign', invariant: INVARIANT });
    r.fakes.end(designer);
    await r.ticks(2); // closes round 3, opens round 4; the outbox row is told
    expect((await r.round(3))?.state).toBe('closed');
    expect((await r.round(3))?.missed).toBe(false);
    expect(r.fakes.notes.filter(note => note.startsWith('Stepped back after round 3'))).toEqual([
      `Stepped back after round 3: redesign, invariant: ${INVARIANT}`,
    ]);
    // No trip and no item for the owner: he sees it on the card, and the breaker did not trip.
    expect(r.fakes.staged).toEqual([]);
    expect((await r.run())?.state).toBe('active');
    await r.ticks(1);
    const fixer = r.fakes.started.find(each => each.requestId === 'round:F12:4:fixer');
    expect(fixer?.prompt.startsWith('THE DESIGN REVIEW DECIDED')).toBe(true);
    expect(fixer?.prompt).toContain(`redesign: rebuild around ${INVARIANT}`);
    r.fakes.end(r.fakes.ferretOf(4, 'fixer'));
    r.fakes.head = { ok: true, value: HEAD_D };
    green(r, HEAD_D);
    await r.ticks(2);
    const reviewer = r.fakes.started.find(each => each.requestId === 'round:F12:4:reviewer-0');
    expect(reviewer?.prompt).toContain('INVARIANT TO CHECK');
    expect(reviewer?.prompt).toContain(INVARIANT);
  });

  test('a patch decision is briefed as keep the approach', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    await verbs(r).submitDesign({ kind: 'ferret', ferret: r.fakes.ferretOf(3, 'design') }, 'd-1', 'F12', {
      ...DESIGN,
      decision: 'patch',
    });
    await r.ticks(3);
    expect(r.fakes.started.find(each => each.requestId === 'round:F12:4:fixer')?.prompt).toContain(
      `patch: keep the approach, enforce ${INVARIANT}`,
    );
  });

  test('it fires at most once per run: a 4th CHANGES round in yet another file is an ordinary fix round', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    await verbs(r).submitDesign({ kind: 'ferret', ferret: r.fakes.ferretOf(3, 'design') }, 'd-1', 'F12', DESIGN);
    await r.ticks(3);
    await changes(r, 4, HEAD_D, 'src/d.ts', 'fnd-3');
    expect((await r.round(4))?.state).toBe('closed');
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.started.filter(each => each.requestId.endsWith(':design'))).toHaveLength(1);
  });

  test('no answer is a missed round, and the rule never fires a second time', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    r.fakes.end(r.fakes.ferretOf(3, 'design'));
    await r.ticks(2);
    expect((await r.round(3))?.missed).toBe(true);
    expect((await r.round(3))?.state).toBe('closed');
    expect(r.fakes.staged).toEqual([]);
    await r.ticks(1);
    expect(r.fakes.started.at(-1)?.requestId).toBe('round:F12:4:fixer');
    expect(r.fakes.started.at(-1)?.prompt.startsWith('THE DESIGN REVIEW DECIDED')).toBe(false);
    await changes(r, 4, HEAD_D, 'src/d.ts', 'fnd-3');
    expect(r.fakes.started.filter(each => each.requestId.endsWith(':design'))).toHaveLength(1);
  });

  test('a design reviewer past its time is asked to stop and the round is missed', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    r.fakes.advance(31 * 60_000);
    await r.ticks(1);
    expect(r.fakes.stopped).toContain(designer);
    expect((await r.round(3))?.missed).toBe(true);
  });

  test('only the design reviewer started for the round may answer, only while it is designing, and the first answer is final', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const service = verbs(r);
    const designer = r.fakes.ferretOf(3, 'design');
    const reviewer = r.fakes.ferretOf(3, 'reviewer-0');
    const refused = async (work: Promise<unknown>): Promise<number> => {
      try {
        await work;
        return 0;
      } catch (error) {
        return error instanceof ApiError ? error.status : -1;
      }
    };
    expect(await refused(service.submitDesign({ kind: 'ferret', ferret: reviewer }, 'x-1', 'F12', DESIGN))).toBe(403);
    expect(await refused(service.submitDesign({ kind: 'owner' } as never, 'x-2', 'F12', DESIGN))).toBe(403);
    await service.submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN);
    // the same words again are the same answer; other words are a conflict
    expect((await service.submitDesign({ kind: 'ferret', ferret: designer }, 'd-2', 'F12', DESIGN)).decision).toBe(
      'redesign',
    );
    expect(
      await refused(
        service.submitDesign({ kind: 'ferret', ferret: designer }, 'd-3', 'F12', { ...DESIGN, decision: 'patch' }),
      ),
    ).toBe(409);
  });

  test('a builder is not the design reviewer: its answer is refused', async () => {
    const r = await rig();
    green(r, HEAD_A);
    await toReviewing(r, HEAD_A, 1);
    const refused = await verbs(r)
      .submitDesign({ kind: 'ferret', ferret: r.fakes.ferretOf(1, 'builder') }, 'd-1', 'F12', DESIGN)
      .then(
        () => 0,
        (error: unknown) => (error instanceof ApiError ? error.status : -1),
      );
    expect(refused).toBe(403); // a builder is not the design reviewer
  });
});

describe('the step back beside the breaker, over the needs ledger', () => {
  const parsed = readMakeSpec(SPEC);
  if (!parsed.ok) throw new Error('the fixture spec must read');
  const pass = (name: string): CheckResult => ({ name, sha: HEAD_A, status: 'pass' });
  const need = (id: string, file: string): Finding => ({
    id,
    issue: `iss-${id}`,
    reviewer: 'fy-r1',
    lens: 'rules',
    file,
    severity: 'high',
    text: `a problem in ${file}`,
    evidence: [{ kind: 'test', detail: 'a failing test' }],
    outsideDiff: false,
  });
  const rounds: readonly RoundFindings[] = [
    { n: 1, findings: [need('a', 'src/a.ts')], missed: false },
    { n: 2, findings: [need('b', 'src/b.ts')], missed: false },
    { n: 3, findings: [need('c', 'src/c.ts')], missed: false },
  ];
  /** What the judge saw OPEN at the two earlier CHANGES judgements. */
  const before = { count: 2, marks: { issues: [digestOf('iss-b')], files: [digestOf('src/b.ts')] } };
  const judged = (over: { roundCap?: number; stepBackFired?: boolean }) =>
    judgeRound({
      head: HEAD_A,
      spec: parsed.value,
      checks: {
        kind: 'ready',
        required: ['local:bun test packages/x', 'ci:lint'],
        checks: [pass('local:bun test packages/x'), pass('ci:lint')],
        notes: [],
      },
      ledger: needsLedger({ rounds, rulings: [], rankedParams: undefined, closed: new Set(['a', 'b']) }),
      missedRounds: 0,
      expectedReviewers: ['fy-r1'],
      verdicts: [{ reviewer: 'fy-r1', sha: HEAD_A, verdict: 'blocked' }],
      deadlineMs: undefined,
      nowMs: 1,
      judgedBefore: before,
      ...over,
    });

  test('round 3 in a new file is a step-back verdict', () => {
    expect(judged({}).outcome.outcome).toBe('step-back');
  });

  test('already fired in the run: another round', () => {
    expect(judged({ stepBackFired: true }).outcome.outcome).toBe('another-round');
  });

  test('the breaker is read first and wins: a used-up round cap is a stop', () => {
    const out = judged({ roundCap: 3 });
    expect(out.trip?.reason).toBe('round-cap');
    expect(out.outcome.outcome).toBe('stop');
  });

  test('open needs left from round 2 keep the round in the same path: another round', () => {
    const out = judgeRound({
      ...{
        head: HEAD_A,
        spec: parsed.value,
        expectedReviewers: ['fy-r1'],
        deadlineMs: undefined,
        nowMs: 1,
        missedRounds: 0,
      },
      checks: {
        kind: 'ready',
        required: ['local:bun test packages/x', 'ci:lint'],
        checks: [pass('local:bun test packages/x'), pass('ci:lint')],
        notes: [],
      },
      verdicts: [{ reviewer: 'fy-r1', sha: HEAD_A, verdict: 'blocked' }],
      ledger: needsLedger({ rounds, rulings: [], rankedParams: undefined, closed: new Set(['a']) }),
      judgedBefore: before,
    });
    expect(out.outcome.outcome).toBe('another-round');
  });
});

describe('what the design reviewer is told', () => {
  const need = (id: string, text: string): Finding => ({
    id,
    issue: `iss-${id}`,
    reviewer: 'fy-r1',
    lens: 'rules',
    file: 'src/a.ts',
    line: 4,
    severity: 'high',
    text,
    evidence: [{ kind: 'test', detail: 'a failing test' }],
    outsideDiff: false,
  });
  const base = { task: 'F12', n: 3, head: HEAD_C, newFiles: ['src/c.ts'], rulings: [] };

  test('without a recorded base it points at the task and the pull request, and an empty round says so', () => {
    const prompt = designReviewerPrompt({ ...base, base: undefined, rounds: [{ n: 1, findings: [] }] });
    expect(prompt).toContain(`up to commit ${HEAD_C}`);
    expect(prompt).toContain('(no findings)');
    expect(prompt).not.toContain('Rulings');
  });

  test('with a base it names the diff; rulings are quoted as data; a finding past the budget is named by id', () => {
    const huge = 'x'.repeat(70_000);
    const ruling: Ruling = {
      finding: need('r', 'ruled'),
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'it does not block',
      evidenceSeen: [],
    };
    const prompt = designReviewerPrompt({
      ...base,
      base: HEAD_A,
      rounds: [{ n: 1, findings: [need('a', huge), need('b', huge)] }],
      rulings: [ruling],
    });
    expect(prompt).toContain(`git diff ${HEAD_A}..${HEAD_C}`);
    expect(prompt).toContain('ruled by fy-lead: it does not block');
    expect(prompt).toContain('- ...and 2 more: read them with `fy round show F12 --round 1`');
    expect(prompt).toContain('src/c.ts');
  });

  test('the whole prompt is bounded however many findings and rulings there are, and says where the rest is', () => {
    const many = Array.from({ length: 132 }, (_, i) => need(`n${String(i)}`, 'y'.repeat(2000)));
    const rulings: Ruling[] = many.map(each => ({
      finding: each,
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'z'.repeat(2000),
      evidenceSeen: [],
    }));
    const prompt = designReviewerPrompt({
      ...base,
      base: HEAD_A,
      rounds: [
        { n: 1, findings: many.slice(0, 66) },
        { n: 2, findings: many.slice(66) },
      ],
      rulings,
    });
    expect(prompt.length).toBeLessThan(120_000);
    expect(prompt).toMatch(/- \.\.\.and \d+ more: read them with `fy round show F12 --round 1`/u);
    expect(prompt).toMatch(/- \.\.\.and \d+ more rulings: read them with `fy round show F12`/u);
    expect(prompt).toContain('fy round design F12 --decision');
  });

  test('a task with a pull request: the whole change is read against the PR base, not the first worker start', () => {
    const prompt = designReviewerPrompt({
      ...base,
      base: HEAD_A,
      prUrl: 'https://github.com/o/r/pull/9',
      rounds: [{ n: 1, findings: [] }],
    });
    expect(prompt).toContain('gh pr view https://github.com/o/r/pull/9 --json baseRefName,baseRefOid');
    expect(prompt).toContain(`git diff <baseRefOid>...${HEAD_C}`);
    expect(prompt).not.toContain(`git diff ${HEAD_A}`);
  });
});

describe('which pull request the design reviewer is sent to', () => {
  const OTHER = 'https://github.com/o/other/pull/8';
  const MINE = 'https://github.com/o/r/pull/9';
  /** The design reviewer's prompt for a task whose PRs are `prs`; the run checks HEAD_C in its third round. */
  const designer = async (prs: ReturnType<typeof pr>[]): Promise<string> => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ prs });
    });
    await changes(r, 1, HEAD_A, 'src/a.ts');
    await changes(r, 2, HEAD_B, 'src/b.ts', 'fnd-1');
    await changes(r, 3, HEAD_C, 'src/c.ts', 'fnd-2');
    await r.ticks(1);
    return r.fakes.started.find(each => each.requestId === 'round:F12:3:design')?.prompt ?? '';
  };

  test('a task with PRs in two repositories sends it to the run’s own, not the first link', async () => {
    const prompt = await designer([pr(OTHER, { revision: HEAD_C }), pr(MINE, { revision: HEAD_C })]);
    expect(prompt).toContain(`gh pr view ${MINE} --json baseRefName,baseRefOid`);
    expect(prompt).not.toContain(OTHER);
  });

  test('a PR of the run’s repository from another branch is not the run’s', async () => {
    const prompt = await designer([
      pr('https://github.com/o/r/pull/4', { headRef: 'work/y', revision: HEAD_C }),
      pr(MINE, { revision: HEAD_C }),
    ]);
    expect(prompt).toContain(`gh pr view ${MINE} `);
    expect(prompt).not.toContain('pull/4');
  });

  test('a lone same-named branch at another head (a fork) is not the run’s: the recorded change base, never that PR', async () => {
    // The reviewer's probe: the run is o/r work/x at HEAD_C; its only repository + branch match is at another commit.
    const prompt = await designer([pr(MINE, { revision: HEAD_B }), pr(OTHER, { revision: HEAD_C })]);
    expect(prompt).not.toContain('gh pr view');
    expect(prompt).not.toContain(MINE);
    expect(prompt).not.toContain(OTHER);
    expect(prompt).toMatch(/git diff [0-9a-f]{40}\.\.c{40}/u);
  });

  test('no PR that is the run’s: the recorded change base, never another PR', async () => {
    const prompt = await designer([pr(OTHER, { revision: HEAD_C })]);
    expect(prompt).not.toContain('gh pr view');
    expect(prompt).not.toContain(OTHER);
    expect(prompt).toMatch(/git diff [0-9a-f]{40}\.\.c{40}/u);
  });
});

describe('who may answer, and what the store keeps', () => {
  test('a design reviewer under another lead is refused, as is a ferret that holds another role', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    const elsewhere = new RoundAuthority({
      roleOf: (task, round, ferret) => r.rounds.roleOf(task, round, ferret),
      parentOf: async () => 'fy-someone-else',
      issueOf: async () => undefined,
    });
    expect(await elsewhere.mayDesign({ kind: 'ferret', ferret: designer }, 'F12', 3)).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('not under the lead'),
    });
    expect(await elsewhere.mayDesign({ kind: 'ferret', ferret: 'fy-nobody' }, 'F12', 3)).toMatchObject({
      allowed: false,
    });
  });

  test('a task with no round has nothing to answer; an answer with no design review on record is a conflict', async () => {
    const r = await rig();
    const status = async (work: Promise<unknown>): Promise<number> =>
      await work.then(
        () => 0,
        (error: unknown) => (error instanceof ApiError ? error.status : -1),
      );
    expect(await status(verbs(r).submitDesign({ kind: 'ferret', ferret: 'x' }, 'd-0', 'F12', DESIGN))).toBe(404);
    // a designer seated in a designing round whose review start was never written: the guarded write matches nothing
    const stepped = await toStepBack();
    await stepped.w.db.exec("DELETE FROM round_designs WHERE task = 'F12'");
    await stepped.ticks(1);
    await stepped.w.db.exec("DELETE FROM round_designs WHERE task = 'F12'");
    const designer = stepped.fakes.ferretOf(3, 'design');
    expect(await status(verbs(stepped).submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN))).toBe(
      409,
    );
  });

  test('the review is marked started once per run generation, and only for an active run', async () => {
    const r = await rig();
    await r.rounds.designs.start({ task: 'F12', generation: 1 }, { round: 2, head: HEAD_A, visit: 1 }, 5);
    await r.rounds.designs.start({ task: 'F12', generation: 1 }, { round: 3, head: HEAD_B, visit: 1 }, 6);
    expect((await r.rounds.designs.of('F12', 1))?.round).toBe(2);
    expect((await r.rounds.designs.of('F12', 1))?.headSha).toBe(HEAD_A);
    await r.rounds.designs.start({ task: 'F99', generation: 1 }, { round: 2, head: HEAD_A, visit: 1 }, 5);
    expect(await r.rounds.designs.of('F99', 1)).toBeUndefined();
  });
});

describe('a design answer out of turn', () => {
  test('a design reviewer seated in a round that is not designing is refused with a conflict', async () => {
    const r = await rig();
    green(r, HEAD_A);
    await toReviewing(r, HEAD_A, 1);
    await r.rounds.addRole('seat-1', {
      task: 'F12',
      round: 1,
      ferret: 'fy-designer',
      role: 'design-reviewer',
      lead: 'fy-lead',
      startedAt: 1,
    });
    const status = await verbs(r)
      .submitDesign({ kind: 'ferret', ferret: 'fy-designer' }, 'd-1', 'F12', DESIGN)
      .then(
        () => 0,
        (error: unknown) => (error instanceof ApiError ? error.status : -1),
      );
    expect(status).toBe(409);
  });
});

const statusOf = async (work: Promise<unknown>): Promise<number> => {
  try {
    await work;
    return 0;
  } catch (error) {
    return error instanceof ApiError ? error.status : -1;
  }
};

describe('the open-needs snapshots decide "different code paths"', () => {
  test('an issue carried across rounds is open in both snapshots: round 3 resolving a newer one and raising a third does NOT step back', async () => {
    const r = await rig();
    await changes(r, 1, HEAD_A, 'src/a.ts'); // A raised
    await changes(r, 2, HEAD_B, 'src/b.ts'); // A stays open, B raised
    await changes(r, 3, HEAD_C, 'src/c.ts', 'fnd-2'); // B resolved, A stays open, C raised
    expect((await r.round(3))?.state).toBe('closed');
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(false);
    expect(await r.rounds.designs.of('F12', 1)).toBeUndefined();
    const seen = await r.rounds.designs.judgedBefore('F12', 1, 4);
    expect(seen.count).toBe(3);
    expect(seen.marks?.files).toEqual([digestOf('src/a.ts'), digestOf('src/c.ts')].sort());
  });

  test('the snapshot is stored with the step back too, and the older issue closed means it fires', async () => {
    const r = await toStepBack();
    const seen = await r.rounds.designs.judgedBefore('F12', 1, 3);
    expect(seen.count).toBe(2);
    expect(seen.marks).toEqual({ issues: [digestOf('iss-2')].sort(), files: [digestOf('src/b.ts')] });
    expect((await r.rounds.designs.judgedBefore('F12', 1, 1)).marks).toBeUndefined();
  });
});

describe('a push after the trigger voids the design review', () => {
  test('a head that moved before the reviewer started: no review for the old head, the rule reads the new one afresh', async () => {
    const r = await toStepBack();
    r.fakes.head = { ok: true, value: HEAD_D };
    green(r, HEAD_D);
    await r.ticks(1);
    expect((await r.round(3))?.state).toBe('reviewing');
    expect((await r.round(3))?.visit).toBe(2);
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(false);
    expect(await r.rounds.designs.of('F12', 1)).toBeUndefined();
  });

  test('a decision about an old head is dropped: the round is not closed on it and the card is told nothing', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    await verbs(r).submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN);
    r.fakes.head = { ok: true, value: HEAD_D };
    green(r, HEAD_D);
    await r.ticks(1);
    expect((await r.round(3))?.state).toBe('reviewing');
    expect((await r.round(3))?.visit).toBe(2);
    expect(r.fakes.notes.some(note => note.startsWith('Stepped back'))).toBe(false);
    expect(await r.rounds.designs.of('F12', 1)).toBeUndefined();
    expect(await r.fakes.ferrets.standing(designer)).toBe('ended');
  });

  test('a live design reviewer is asked to stop when the head moves under it', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    r.fakes.head = { ok: true, value: HEAD_D };
    green(r, HEAD_D);
    await r.ticks(1);
    expect(r.fakes.stopped).toContain(designer);
  });

  test('a head nobody can read waits: nothing is decided on it', async () => {
    const r = await toStepBack();
    r.fakes.head = { ok: false, error: 'git is gone' };
    await r.ticks(2);
    expect((await r.round(3))?.state).toBe('designing');
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(false);
  });
});

describe('a design launch that cannot happen', () => {
  test('a refused launch is counted apart from a wait for capacity and reaches the missed-round path', async () => {
    const r = await toStepBack();
    r.fakes.startRefusal = 'the runtime cannot launch';
    await r.ticks(6);
    expect((await r.rounds.designs.of('F12', 1))?.launchFailures).toBe(3);
    expect((await r.round(3))?.missed).toBe(true);
    expect((await r.round(3))?.state).toBe('closed');
    expect(r.fakes.notes.some(note => note.includes('could not be started'))).toBe(true);
  });

  test('a design reviewer whose launch failed is tried again: three launches, not two, and each failed launch counts once', async () => {
    const r = await toStepBack();
    const ids = failingLaunches(r, 3);
    await r.ticks(8);
    expect(ids.filter(id => id.startsWith('round:F12:3:design'))).toHaveLength(3);
    expect((await r.rounds.designs.of('F12', 1))?.launchFailures).toBe(3);
    expect((await r.round(3))?.missed).toBe(true);
    expect(r.fakes.notes.some(note => note.includes('tried 3 times'))).toBe(true);
  });

  test('a design reviewer whose second launch is good: no round missed, one design reviewer', async () => {
    const r = await toStepBack();
    const ids = failingLaunches(r, 1);
    await r.ticks(4);
    expect(ids.filter(id => id.startsWith('round:F12:3:design'))).toHaveLength(2);
    expect(r.fakes.started.filter(each => each.requestId.startsWith('round:F12:3:design'))).toHaveLength(1);
    expect((await r.round(3))?.missed).toBeFalsy();
  });

  test('a wait for capacity is not a failure: the round stays designing however long it waits', async () => {
    const r = await toStepBack();
    r.fakes.gateRefusal = 'the machine is busy';
    await r.ticks(6);
    expect((await r.rounds.designs.of('F12', 1))?.launchFailures).toBe(0);
    expect((await r.round(3))?.state).toBe('designing');
    r.fakes.gateRefusal = undefined;
    await r.ticks(1);
    expect(r.fakes.started.some(each => each.requestId === 'round:F12:3:design')).toBe(true);
  });
});

describe('one durable deadline', () => {
  test('with no limit named by the project the design reviewer has its own 45 minutes', async () => {
    const r = await toStepBack(Number.POSITIVE_INFINITY);
    const at = r.fakes.now;
    await r.ticks(1);
    expect((await r.rounds.designs.of('F12', 1))?.deadline).toBe(at + 45 * 60_000);
  });

  test('the deadline is stored with the seat when it is launched', async () => {
    const r = await toStepBack();
    const at = r.fakes.now;
    await r.ticks(1);
    expect((await r.rounds.designs.of('F12', 1))?.deadline).toBe(at + r.fakes.roleMs);
  });

  test('an answer after the deadline is refused and never used: the round is missed', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    r.fakes.advance(r.fakes.roleMs + 1);
    expect(await statusOf(verbs(r).submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN))).toBe(409);
    await r.ticks(1);
    expect((await r.round(3))?.missed).toBe(true);
    expect(r.fakes.notes.some(note => note.startsWith('Stepped back'))).toBe(false);
  });

  test('an answer exactly on the deadline is on time', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    r.fakes.advance(r.fakes.roleMs);
    await verbs(r).submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN);
    r.fakes.end(designer);
    await r.ticks(2);
    expect((await r.round(3))?.missed).toBe(false);
  });

  test('an on-time answer that lands while the runner is deciding a miss still advances the round and tells the card', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    const service = verbs(r);
    let landed = false;
    // The designer answers and ends in the gap between the runner's read of the row and its miss.
    r.fakes.ferrets.standing = async ferret => {
      if (ferret === designer && !landed) {
        landed = true;
        await service.submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN);
        return 'ended';
      }
      return 'ended';
    };
    await r.ticks(3);
    expect((await r.round(3))?.state).toBe('closed');
    expect((await r.round(3))?.missed).toBe(false);
    expect(r.fakes.notes.filter(note => note.startsWith('Stepped back after round 3'))).toHaveLength(1);
  });
});

describe('an exact retry of the answer that won', () => {
  test('is the same answer after the run has moved on to the next round, not a refusal', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    const service = verbs(r);
    await service.submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN);
    r.fakes.end(designer);
    await r.ticks(3);
    expect((await r.round(4))?.state).toBe('building');
    const again = await service.submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN);
    expect(again).toEqual({ task: 'F12', round: 3, decision: 'redesign', invariant: INVARIANT });
    expect(
      await statusOf(
        service.submitDesign({ kind: 'ferret', ferret: designer }, 'd-9', 'F12', { ...DESIGN, why: 'else' }),
      ),
    ).toBe(409);
  });
});

describe('the head is read again right before the effect', () => {
  const quiet = (r: Rig): void => {
    (r.fakes.limits as { gate: unknown }).gate = async () => ({ open: true });
  };

  test('a push while the launch gate is read launches no reviewer for the old head', async () => {
    const r = await toStepBack();
    (r.fakes.limits as { gate: unknown }).gate = async () => {
      r.fakes.head = { ok: true, value: HEAD_D };
      return { open: true };
    };
    await r.ticks(1);
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(false);
    quiet(r);
    green(r, HEAD_D);
    await r.ticks(1);
    expect((await r.round(3))?.state).toBe('reviewing');
    expect((await r.round(3))?.visit).toBe(2);
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(false);
  });

  test('a head that cannot be read at the launch launches nothing either', async () => {
    const r = await toStepBack();
    (r.fakes.limits as { gate: unknown }).gate = async () => {
      r.fakes.head = { ok: false, error: 'git is gone' };
      return { open: true };
    };
    await r.ticks(1);
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(false);
    quiet(r);
    r.fakes.head = { ok: true, value: HEAD_C };
    await r.ticks(1);
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(true);
  });

  test('a push while the stored answer is read does not close the round on it or tell the card', async () => {
    const r = await toStepBack();
    await r.ticks(1);
    const designer = r.fakes.ferretOf(3, 'design');
    await verbs(r).submitDesign({ kind: 'ferret', ferret: designer }, 'd-1', 'F12', DESIGN);
    r.fakes.end(designer);
    green(r, HEAD_D);
    const real = r.fakes.board.facts;
    let calls = 0;
    r.fakes.board.facts = async task => {
      calls += 1;
      if (calls === 2) r.fakes.head = { ok: true, value: HEAD_D };
      return await real(task);
    };
    await r.ticks(1);
    r.fakes.board.facts = real;
    expect((await r.round(3))?.state).toBe('reviewing');
    expect((await r.round(3))?.visit).toBe(2);
    expect(r.fakes.notes.some(note => note.startsWith('Stepped back'))).toBe(false);
    expect(await r.rounds.designs.of('F12', 1)).toBeUndefined();
  });

  test('a saved review about another head or visit is void: it goes in the transition that moves the visit', async () => {
    const r = await toStepBack();
    await r.rounds.designs.start({ task: 'F12', generation: 1 }, { round: 3, head: HEAD_C, visit: 9 }, 1);
    await r.ticks(1);
    expect((await r.round(3))?.state).toBe('reviewing');
    expect((await r.round(3))?.visit).toBe(2);
    expect(await r.rounds.designs.of('F12', 1)).toBeUndefined();
  });
});

/** Findings through the real store, `count` of them in batches of the verb's limit, each on one of `files`. */
const raise = async (
  r: Rig,
  n: number,
  head: string,
  ferret: string,
  ids: string,
  count: number,
  file: (i: number) => string,
  text: string,
) => {
  for (let from = 0; from < count; from += 25) {
    const batch = Array.from({ length: Math.min(25, count - from) }, (_, k) => ({
      ...NEED,
      file: file(from + k),
      text,
    }));
    const written = await r.rounds.submitFindings(
      { caller: ferret, requestId: `long-${ids}-${String(from)}` },
      { task: 'F12', round: n, sha: head, findings: batch as never },
    );
    if (!written.ok) throw new Error(`the findings were refused (${written.error})`);
  }
};

/** A 498-character path of eight CJK components: about 1.5 KB encoded. */
const longPath = (dir: string, i: number): string =>
  `${dir}/${Array.from({ length: 7 }, (_, k) => String.fromCodePoint(0x4e00 + i + k).repeat(60)).join('/')}/f${String(i)}.ts`.slice(
    0,
    498,
  );

describe('valid long findings never wedge the judgement or the design reviewer', () => {
  test('three rounds of long needs on long paths: every judgement completes and the stored snapshots stay small', async () => {
    const r = await rig();
    for (const [n, head, dir] of [
      [1, HEAD_A, 'a'],
      [2, HEAD_B, 'a'],
      [3, HEAD_C, 'a'],
    ] as const) {
      green(r, head);
      const reviewer = await toReviewing(r, head, n);
      await raise(r, n, head, reviewer, `r${String(n)}`, 60, i => longPath(dir, i % 20), '字'.repeat(1900));
      await review(r, reviewer, n, head, 'blocked');
      await r.ticks(2);
      expect((await r.round(n))?.state).toBe('closed');
    }
    expect((await r.round(4))?.state).toBe('building');
    const seen = await r.rounds.designs.judgedBefore('F12', 1, 4);
    expect(seen.count).toBe(3);
    expect(JSON.stringify(seen.marks).length).toBeLessThan(10_000);
    // The reads of the round's seats carry no prompt, so a long prompt can never make them too big to read.
    expect((await r.ledger.starts('F12', 3)).every(seat => !('prompt' in seat))).toBe(true);
  });

  test('a long round 3 in a new directory: the design prompt stays under its cap, the seat reads fine and a miss still comes', async () => {
    const r = await rig();
    await changes(r, 1, HEAD_A, 'src/a.ts');
    await changes(r, 2, HEAD_B, 'src/b.ts', 'fnd-1');
    green(r, HEAD_C);
    const reviewer = await toReviewing(r, HEAD_C, 3);
    await raise(r, 3, HEAD_C, reviewer, 'long', 100, i => longPath('new', i), '字'.repeat(1990));
    await review(r, reviewer, 3, HEAD_C, 'blocked', [], [{ finding: 'fnd-2', outcome: 'resolved' }]);
    await r.ticks(3);
    const started = r.fakes.started.find(each => each.requestId === 'round:F12:3:design');
    expect(started).toBeDefined();
    expect(Buffer.byteLength(started?.prompt ?? '', 'utf8')).toBeLessThanOrEqual(100_000);
    expect(started?.prompt).toContain('fy round show F12');
    // Ticks after the launch read the round's seats and the saved seat: they must not throw or stall.
    await r.ticks(2);
    expect((await r.round(3))?.state).toBe('designing');
    r.fakes.advance(r.fakes.roleMs + 1);
    await r.ticks(2);
    expect((await r.round(3))?.missed).toBe(true);
  });
});
