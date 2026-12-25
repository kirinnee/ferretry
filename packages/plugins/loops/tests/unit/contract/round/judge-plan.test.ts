import { describe, test } from 'bun:test';
import should from 'should';
import {
  BreakerInputSchema,
  BreakerTripSchema,
  breakerLimitsOf,
  DEFAULT_ROUNDS,
  evaluateBreaker,
  judge,
  JudgeInputSchema,
  mayArmAutoMerge,
  ReviewTagSchema,
  reviewPlan as reviewPlanWith,
  type JudgeInput,
} from '../../../../contract/index.ts';
import { finding, sha } from './support.ts';

const HEAD = sha('b');
const OLD = sha('a');

/** A round that should pass: tweak one field per test. */
const ready = (over: Record<string, unknown> = {}): JudgeInput =>
  JudgeInputSchema.parse({
    headSha: HEAD,
    requiredChecks: ['unit'],
    openNeeds: [],
    checks: [{ name: 'unit', sha: HEAD, status: 'pass' }],
    goals: [{ id: 'G1', provedOn: HEAD }],
    expectedReviewers: ['sol', 'opus'],
    verdicts: [
      { reviewer: 'sol', sha: HEAD, verdict: 'ready' },
      { reviewer: 'opus', sha: HEAD, verdict: 'ready' },
    ],
    pendingReviewers: [],
    trip: null,
    ...over,
  });

/** The review plan with no setting of a person: `auto`, the rule of the size and risk. */
const reviewPlan = (
  size: Parameters<typeof reviewPlanWith>[0],
  risk: Parameters<typeof reviewPlanWith>[1],
  tags: Parameters<typeof reviewPlanWith>[2],
  performance?: Parameters<typeof reviewPlanWith>[3],
) => reviewPlanWith(size, risk, tags, performance, 'auto');

const tripOf = (over: Record<string, unknown>) =>
  evaluateBreaker(
    BreakerInputSchema.parse({ rounds: [], missedRounds: 0, nowMs: 0, ...breakerLimitsOf(DEFAULT_ROUNDS), ...over }),
  );

describe('judge', () => {
  test('passes when nothing is open, checks are green, goals proved and verdicts are on the head', () => {
    should(judge(ready())).eql({ outcome: 'pass' });
  });

  test('a lone need with a READY co-reviewer still blocks', () => {
    const j = ready({ openNeeds: [finding({ id: 'lone' })] });
    should(judge(j).outcome).equal('another-round');
    should(mayArmAutoMerge(j)).be.false();
  });

  test('a verdict on an old sha never passes', () => {
    const j = ready({
      verdicts: [
        { reviewer: 'sol', sha: HEAD, verdict: 'ready' },
        { reviewer: 'opus', sha: OLD, verdict: 'ready' },
      ],
    });
    const out = judge(j);
    should(out.outcome).equal('another-round');
    if (out.outcome === 'another-round') should(out.reasons.join(' ')).match(/older commit and are void: opus/u);
    should(mayArmAutoMerge(j)).be.false();
  });

  test('a push after every verdict voids all of them', () => {
    const j = ready({
      headSha: sha('c'),
      goals: [{ id: 'G1', provedOn: sha('c') }],
      checks: [{ name: 'unit', sha: sha('c'), status: 'pass' }],
    });
    should(judge(j).outcome).equal('another-round');
  });

  test('an old-sha BLOCKED verdict in the history does not block: it is void, not a standing veto', () => {
    const j = ready({
      verdicts: [
        { reviewer: 'sol', sha: OLD, verdict: 'blocked' },
        { reviewer: 'sol', sha: HEAD, verdict: 'ready' },
        { reviewer: 'opus', sha: HEAD, verdict: 'ready' },
      ],
    });
    should(judge(j)).eql({ outcome: 'pass' });
    should(mayArmAutoMerge(j)).be.true();
  });

  test('a blocked verdict on the head does not pass, and a reviewer nobody expected can still block', () => {
    const j = ready({
      verdicts: [
        { reviewer: 'sol', sha: HEAD, verdict: 'ready' },
        { reviewer: 'opus', sha: HEAD, verdict: 'blocked' },
      ],
    });
    should(judge(j).outcome).equal('another-round');
    const extra = ready({
      verdicts: [
        { reviewer: 'sol', sha: HEAD, verdict: 'ready' },
        { reviewer: 'opus', sha: HEAD, verdict: 'ready' },
        { reviewer: 'gpt', sha: HEAD, verdict: 'blocked' },
      ],
    });
    const out = judge(extra);
    should(out.outcome).equal('another-round');
    if (out.outcome === 'another-round')
      should(out.reasons.join(' ')).match(/blocked verdict on the current head from: gpt/u);
  });

  test('a ready and a blocked from one reviewer on the head are refused at the boundary, in either order', () => {
    for (const order of [
      ['ready', 'blocked'],
      ['blocked', 'ready'],
    ] as const) {
      const parsed = JudgeInputSchema.safeParse({
        ...ready(),
        expectedReviewers: ['sol'],
        verdicts: order.map(verdict => ({ reviewer: 'sol', sha: HEAD, verdict })),
      });
      should(parsed.success).be.false();
    }
  });

  test('a missing verdict from an expected reviewer does not pass', () => {
    should(judge(ready({ verdicts: [{ reviewer: 'sol', sha: HEAD, verdict: 'ready' }] })).outcome).equal(
      'another-round',
    );
  });

  test('a goal proved on an older commit, or not at all, does not pass', () => {
    should(judge(ready({ goals: [{ id: 'G1', provedOn: OLD }] })).outcome).equal('another-round');
    should(judge(ready({ goals: [{ id: 'G1', provedOn: null }] })).outcome).equal('another-round');
  });

  test('no goals to prove is refused at the boundary, and judge() itself never passes it', () => {
    should(JudgeInputSchema.safeParse({ ...ready(), goals: [] }).success).be.false();
    should(judge({ ...ready(), goals: [] }).outcome).equal('another-round');
  });

  test('duplicate goal ids or expected reviewers are refused', () => {
    const dupe = [
      { id: 'G1', provedOn: HEAD },
      { id: 'G1', provedOn: null },
    ];
    should(JudgeInputSchema.safeParse({ ...ready(), goals: dupe }).success).be.false();
    should(JudgeInputSchema.safeParse({ ...ready(), expectedReviewers: ['sol', 'sol'] }).success).be.false();
  });

  test('red, pending or absent checks on the head do not pass', () => {
    should(judge(ready({ checks: [{ name: 'unit', sha: HEAD, status: 'fail' }] })).outcome).equal('another-round');
    should(judge(ready({ checks: [{ name: 'unit', sha: HEAD, status: 'pending' }] })).outcome).equal('another-round');
    should(judge(ready({ checks: [] })).outcome).equal('another-round');
  });

  test('green checks from an OLDER commit never arm the merge for the new head', () => {
    const j = ready({ checks: [{ name: 'unit', sha: OLD, status: 'pass' }] });
    should(judge(j).outcome).equal('another-round');
    should(mayArmAutoMerge(j)).be.false();
  });

  test('a red check on an older commit does not block the head', () => {
    const j = ready({
      checks: [
        { name: 'unit', sha: OLD, status: 'fail' },
        { name: 'unit', sha: HEAD, status: 'pass' },
      ],
    });
    should(judge(j)).eql({ outcome: 'pass' });
  });

  test('no expected reviewer means nothing was reviewed', () => {
    should(judge(ready({ expectedReviewers: [], verdicts: [] })).outcome).equal('another-round');
  });

  test('a pending review does not pass', () => {
    should(judge(ready({ pendingReviewers: ['sol'] })).outcome).equal('another-round');
  });

  test('a tripped breaker stops the loop when nothing passes', () => {
    const out = judge(ready({ openNeeds: [finding({ id: 'n' })], trip: tripOf({ missedRounds: 2 }) }));
    should(out.outcome).equal('stop');
    if (out.outcome === 'stop') should(out.reason.reason).equal('missed-rounds');
  });

  test('a pass wins over a tripped breaker that is only about being slow', () => {
    should(judge(ready({ trip: tripOf({ missedRounds: 2 }) })).outcome).equal('pass');
  });

  test('an expired running card stops even when every gate is green: a late verdict does not un-fail it', () => {
    const trip = tripOf({ deadlineMs: 100, nowMs: 101 });
    should(trip?.reason).equal('deadline-passed');
    const j = ready({ trip });
    const out = judge(j);
    should(out.outcome).equal('stop');
    if (out.outcome === 'stop') should(out.reason.reason).equal('deadline-passed');
    should(mayArmAutoMerge(j)).be.false();
  });

  test('bad input is refused at the boundary', () => {
    should(JudgeInputSchema.safeParse({ ...ready(), headSha: '' }).success).be.false();
    should(
      JudgeInputSchema.safeParse({ ...ready(), checks: [{ name: 'u', sha: HEAD, status: 'maybe' }] }).success,
    ).be.false();
  });

  test('"unknown" or an abbreviated sha is not a commit: it is refused for the head, a proof, a check and a verdict', () => {
    should(JudgeInputSchema.safeParse({ ...ready(), headSha: 'unknown' }).success).be.false();
    should(JudgeInputSchema.safeParse({ ...ready(), headSha: 'bbbb222' }).success).be.false();
    should(JudgeInputSchema.safeParse({ ...ready(), headSha: HEAD.toUpperCase() }).success).be.false();
    should(JudgeInputSchema.safeParse({ ...ready(), goals: [{ id: 'G1', provedOn: 'unknown' }] }).success).be.false();
    should(
      JudgeInputSchema.safeParse({ ...ready(), checks: [{ name: 'u', sha: 'unknown', status: 'pass' }] }).success,
    ).be.false();
    should(
      JudgeInputSchema.safeParse({ ...ready(), verdicts: [{ reviewer: 'sol', sha: 'unknown', verdict: 'ready' }] })
        .success,
    ).be.false();
  });

  test('a trip must be a real breaker trip: false, a string and a hollow object are refused', () => {
    for (const trip of [
      false,
      'garbage',
      {},
      { reason: 'round-cap' },
      { ...tripOf({ missedRounds: 2 }), reasons: [] },
    ]) {
      should(JudgeInputSchema.safeParse({ ...ready(), trip }).success).be.false();
    }
    should(JudgeInputSchema.safeParse({ ...ready(), trip: tripOf({ missedRounds: 2 }) }).success).be.true();
  });
});

describe('BreakerTripSchema', () => {
  test('accepts what evaluateBreaker produces and nothing looser', () => {
    const trip = tripOf({ missedRounds: 2, deadlineMs: 5 });
    should(BreakerTripSchema.parse(trip)).eql(trip);
    should(BreakerTripSchema.safeParse({ ...trip, reason: 'deadline-passed' }).success).be.false();
    should(BreakerTripSchema.safeParse({ ...trip, reason: 'because' }).success).be.false();
    should(BreakerTripSchema.safeParse({ ...trip, choices: ['drop'] }).success).be.false();
    should(BreakerTripSchema.safeParse({ ...trip, message: ' ' }).success).be.false();
  });
});

describe('mayArmAutoMerge', () => {
  test('true only when the judge passes on the current head and no review is pending', () => {
    should(mayArmAutoMerge(ready())).be.true();
  });

  test('false while a review is pending, even if everything else is ready', () => {
    should(mayArmAutoMerge(ready({ pendingReviewers: ['gpt'] }))).be.false();
  });

  test('false when the judge does not pass', () => {
    should(mayArmAutoMerge(ready({ checks: [{ name: 'unit', sha: HEAD, status: 'fail' }] }))).be.false();
  });
});

describe('reviewPlan', () => {
  test('tiny or small at low risk gets ONE reviewer', () => {
    for (const size of ['tiny', 'small'] as const) {
      const p = reviewPlan(size, 'low', []);
      should(p.reviewers).equal(1);
      should(p.differentMakers).be.false();
    }
  });

  test('risk outranks size: a tiny change at medium or high risk gets two', () => {
    should(reviewPlan('tiny', 'medium', []).reviewers).equal(2);
    should(reviewPlan('tiny', 'high', []).reviewers).equal(2);
  });

  test('a medium or large change gets two reviewers of different makers, even at low risk', () => {
    for (const size of ['medium', 'large'] as const) {
      const p = reviewPlan(size, 'low', []);
      should(p.reviewers).equal(2);
      should(p.differentMakers).be.true();
    }
  });

  test('spec-fit, rules and edge-cases are always on', () => {
    should(reviewPlan('tiny', 'low', []).lenses).eql(['spec-fit', 'rules', 'edge-cases']);
  });

  test('tags add their lenses once each, in a fixed order', () => {
    const p = reviewPlan('large', 'high', ['performance', 'security', 'performance']);
    should(p.lenses).eql(['spec-fit', 'rules', 'edge-cases', 'security', 'performance']);
  });

  test("the performance lens carries the spec's ranked parameters and mode; other plans carry none", () => {
    const spec = { ranked: ['latency', 'throughput', 'cost'], mode: 'absolute' } as const;
    should(reviewPlan('large', 'high', ['performance'], spec).performance).eql(spec);
    should(reviewPlan('large', 'high', ['performance']).performance).be.null();
    should(reviewPlan('large', 'high', ['data'], spec).performance).be.null();
  });

  test('"speed" is not a tag any more: it is performance', () => {
    should(ReviewTagSchema.safeParse('speed').success).be.false();
    should(ReviewTagSchema.safeParse('performance').success).be.true();
  });
});

describe('judge: check names are exact (finding 11)', () => {
  test('`lint` and `lint ` are two checks: a failing `lint ` does not block a required `lint`, and parsing never throws', () => {
    const checks = [
      { name: 'lint', sha: HEAD, status: 'pass' },
      { name: 'lint ', sha: HEAD, status: 'fail' },
      { name: 'unit', sha: HEAD, status: 'pass' },
    ];
    const parsed = JudgeInputSchema.safeParse({ ...ready(), requiredChecks: ['lint', 'unit'], checks });
    should(parsed.success).be.true();
    if (parsed.success) {
      should(parsed.data.checks.map(c => c.name)).eql(['lint', 'lint ', 'unit']);
      should(judge(parsed.data)).eql({ outcome: 'pass' });
    }
  });

  test('a REQUIRED name keeps its trailing space: `lint ` required is not met by a green `lint`', () => {
    const j = JudgeInputSchema.parse({
      ...ready(),
      requiredChecks: ['lint '],
      checks: [{ name: 'lint', sha: HEAD, status: 'pass' }],
    });
    should(j.requiredChecks).eql(['lint ']);
    should(judge(j).outcome).equal('another-round');
  });

  test('the exact same name twice on the head is still refused by the schema (the engine collapses it first)', () => {
    should(
      JudgeInputSchema.safeParse({
        ...ready(),
        checks: [
          { name: 'lint ', sha: HEAD, status: 'fail' },
          { name: 'lint ', sha: HEAD, status: 'pass' },
        ],
      }).success,
    ).be.false();
  });
});

describe('judge: every REQUIRED check must be reported on the head and pass (r2 blocker 1)', () => {
  const two = (over: Record<string, unknown> = {}): JudgeInput => ready({ requiredChecks: ['lint', 'unit'], ...over });

  test('partial CI cannot arm auto-merge: unit is green only on the old commit', () => {
    const j = two({
      checks: [
        { name: 'lint', sha: HEAD, status: 'pass' },
        { name: 'unit', sha: OLD, status: 'pass' },
      ],
    });
    const out = judge(j);
    should(out.outcome).equal('another-round');
    if (out.outcome === 'another-round')
      should(out.reasons.join(' ')).match(/required checks not reported on the current head: unit/u);
    should(mayArmAutoMerge(j)).be.false();
  });

  test('a required check still pending or failing on the head blocks, a required one that is absent blocks', () => {
    for (const status of ['pending', 'fail'] as const) {
      const j = two({
        checks: [
          { name: 'lint', sha: HEAD, status: 'pass' },
          { name: 'unit', sha: HEAD, status },
        ],
      });
      should(judge(j).outcome).equal('another-round');
      should(mayArmAutoMerge(j)).be.false();
    }
    should(judge(two({ checks: [{ name: 'lint', sha: HEAD, status: 'pass' }] })).outcome).equal('another-round');
  });

  test('every required check reported and green on the head passes; a check nobody requires is ignored', () => {
    const checks = [
      { name: 'lint', sha: HEAD, status: 'pass' },
      { name: 'unit', sha: HEAD, status: 'pass' },
      { name: 'coverage-report', sha: HEAD, status: 'fail' },
    ];
    should(judge(two({ checks }))).eql({ outcome: 'pass' });
    should(mayArmAutoMerge(two({ checks }))).be.true();
  });

  test('the required list is never empty or repeated, and a check has one result per commit', () => {
    should(JudgeInputSchema.safeParse({ ...ready(), requiredChecks: [] }).success).be.false();
    should(JudgeInputSchema.safeParse({ ...ready(), requiredChecks: ['unit', 'unit'] }).success).be.false();
    should(
      JudgeInputSchema.safeParse({
        ...ready(),
        checks: [
          { name: 'unit', sha: HEAD, status: 'fail' },
          { name: 'unit', sha: HEAD, status: 'pass' },
        ],
      }).success,
    ).be.false();
  });
});
