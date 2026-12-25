import { describe, test } from 'bun:test';
import should from 'should';
import { BreakerTripSchema, OWNER_CHOICES, ReviewTagSchema, reviewPlan } from '../../../../contract/index.ts';

describe('BreakerTripSchema', () => {
  test('accepts a stop with its reasons in order and the four choices, and nothing looser', () => {
    const trip = {
      reason: 'missed-rounds',
      reasons: ['missed-rounds', 'deadline-passed'],
      message: 'Two rounds did not finish.',
      choices: [...OWNER_CHOICES],
    };
    should(BreakerTripSchema.parse(trip)).eql(trip);
    should(BreakerTripSchema.safeParse({ ...trip, reason: 'deadline-passed' }).success).be.false();
    should(BreakerTripSchema.safeParse({ ...trip, reason: 'because' }).success).be.false();
    should(BreakerTripSchema.safeParse({ ...trip, choices: ['drop'] }).success).be.false();
    should(BreakerTripSchema.safeParse({ ...trip, message: ' ' }).success).be.false();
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

