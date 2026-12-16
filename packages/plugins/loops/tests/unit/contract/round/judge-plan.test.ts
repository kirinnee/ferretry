import { describe, test } from 'bun:test';
import should from 'should';
import {
  evaluateBreaker,
  BreakerInputSchema,
  judge,
  JudgeInputSchema,
  mayArmAutoMerge,
  ReviewTagSchema,
  reviewPlan,
  type JudgeInput,
} from '../../../../contract/index.ts';
import { finding } from './support.ts';

const HEAD = 'bbbb222';
const OLD = 'aaaa111';

/** A round that should pass: tweak one field per test. */
const ready = (over: Partial<JudgeInput> = {}): JudgeInput =>
  JudgeInputSchema.parse({
    headSha: HEAD,
    openNeeds: [],
    checks: [{ name: 'unit', status: 'pass' }],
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
    if (out.outcome === 'another-round') should(out.reasons.join(' ')).match(/older commit are void: opus/u);
    should(mayArmAutoMerge(j)).be.false();
  });

  test('a push after every verdict voids all of them', () => {
    const j = ready({ headSha: 'cccc333' });
    should(judge(j).outcome).equal('another-round');
  });

  test('a blocked verdict on the head does not pass', () => {
    const j = ready({
      verdicts: [
        { reviewer: 'sol', sha: HEAD, verdict: 'ready' },
        { reviewer: 'opus', sha: HEAD, verdict: 'blocked' },
      ],
    });
    should(judge(j).outcome).equal('another-round');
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

  test('red, pending or absent checks do not pass', () => {
    should(judge(ready({ checks: [{ name: 'unit', status: 'fail' }] })).outcome).equal('another-round');
    should(judge(ready({ checks: [{ name: 'unit', status: 'pending' }] })).outcome).equal('another-round');
    should(judge(ready({ checks: [] })).outcome).equal('another-round');
  });

  test('no expected reviewer means nothing was reviewed', () => {
    should(judge(ready({ expectedReviewers: [], verdicts: [] })).outcome).equal('another-round');
  });

  test('a pending review does not pass', () => {
    should(judge(ready({ pendingReviewers: ['sol'] })).outcome).equal('another-round');
  });

  test('a tripped breaker stops the loop when nothing passes', () => {
    const trip = evaluateBreaker(BreakerInputSchema.parse({ rounds: [], missedRounds: 2, nowMs: 0 }));
    const out = judge(ready({ openNeeds: [finding({ id: 'n' })], trip }));
    should(out.outcome).equal('stop');
    if (out.outcome === 'stop') should(out.reason.reason).equal('missed-rounds');
  });

  test('a pass wins over a tripped breaker', () => {
    const trip = evaluateBreaker(BreakerInputSchema.parse({ rounds: [], missedRounds: 2, nowMs: 0 }));
    should(judge(ready({ trip })).outcome).equal('pass');
  });

  test('bad input is refused at the boundary', () => {
    should(JudgeInputSchema.safeParse({ ...ready(), headSha: '' }).success).be.false();
    should(JudgeInputSchema.safeParse({ ...ready(), checks: [{ name: 'u', status: 'maybe' }] }).success).be.false();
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
    should(mayArmAutoMerge(ready({ checks: [{ name: 'unit', status: 'fail' }] }))).be.false();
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
    should(p.performanceCitesRankedParams).be.true();
    should(reviewPlan('large', 'high', ['data']).performanceCitesRankedParams).be.false();
  });

  test('"speed" is not a tag any more: it is performance', () => {
    should(ReviewTagSchema.safeParse('speed').success).be.false();
    should(ReviewTagSchema.safeParse('performance').success).be.true();
  });
});
