import { describe, test } from 'bun:test';
import should from 'should';
import {
  BreakerInputSchema,
  breakerLimitsOf,
  DEFAULT_ROUNDS,
  evaluateBreaker,
  OWNER_CHOICES,
  trackRepeats,
  type Finding,
} from '../../../../contract/index.ts';
import { finding } from './support.ts';

const a = finding({ id: 'a', line: 1 });
const aMoved = finding({ id: 'a2', issue: 'I-a', line: 2 });
const b = finding({ id: 'b', file: 'src/b.ts' });
const a2 = finding({ id: 'a2x', file: 'src/a2.ts' });
const c = finding({ id: 'c', file: 'src/c.ts' });

describe('trackRepeats', () => {
  test('a new need has no repeats and starts in the current round', () => {
    should(trackRepeats([[a]], [b])).eql([{ need: b, repeatCount: 0, firstRound: 2 }]);
  });

  test('a need matching an earlier round is a repeat; each round counts once', () => {
    const sameIssue = finding({ id: 'a3', issue: 'I-a', line: 1 });
    const t = trackRepeats([[a, sameIssue], [sameIssue]], [a]);
    should(t[0]?.repeatCount).equal(2);
    should(t[0]?.firstRound).equal(1);
  });

  test('the same issue moved to another line, in other words, is the same need', () => {
    should(trackRepeats([[a]], [{ ...aMoved, text: 'quite different words' }])[0]?.repeatCount).equal(1);
  });

  test('a different issue at the same file, line, lens and wording is NOT a repeat', () => {
    const lookalike = finding({ id: 'look', line: 1, text: a.text });
    should(trackRepeats([[a]], [lookalike])[0]?.repeatCount).equal(0);
  });

  test('round one has nothing earlier', () => {
    should(trackRepeats([], [a])[0]).eql({ need: a, repeatCount: 0, firstRound: 1 });
  });
});

const input = (rounds: readonly (readonly Finding[])[], over: Record<string, unknown> = {}) =>
  BreakerInputSchema.parse({ rounds, missedRounds: 0, nowMs: 1_000, ...breakerLimitsOf(DEFAULT_ROUNDS), ...over });

describe('evaluateBreaker', () => {
  test('a loop making progress does not trip', () => {
    should(evaluateBreaker(input([[a], [b]]))).be.null();
    should(evaluateBreaker(input([]))).be.null();
  });

  test('the same open needs across THREE rounds trip it (two fixes failed)', () => {
    const trip = evaluateBreaker(input([[a], [a], [a]]));
    should(trip?.reason).equal('same-needs-open');
    should(trip?.reasons).eql(['same-needs-open', 'repeat-need']);
  });

  test('one need open two rounds does not trip it: one failed fix is not yet "the same needs"', () => {
    should(evaluateBreaker(input([[a], [a]]))).be.null();
  });

  test('only the LAST three rounds count', () => {
    should(evaluateBreaker(input([[a], [b], [a], [a]]))?.reason).equal('repeat-need');
    should(evaluateBreaker(input([[b], [a], [a], [a]]))?.reason).equal('same-needs-open');
  });

  test('empty rounds are not "the same needs open"', () => {
    should(evaluateBreaker(input([[], [], []]))).be.null();
  });

  test('one need gone and another added is progress, not the same needs', () => {
    should(
      evaluateBreaker(
        input([
          [a, b],
          [b, a2],
          [a2, c],
        ]),
      ),
    ).be.null();
  });

  test('needs are the same set by ISSUE: a moved need is the same, two lookalikes at a reused line are not', () => {
    should(evaluateBreaker(input([[a], [aMoved], [a]]))?.reason).equal('same-needs-open');
    // Round 2 fixes Y and X moves to Y's old line: one issue left, a different set from {X, Y}.
    const x1 = finding({ id: 'x1', issue: 'X', line: 17, text: 'quoted requirement' });
    const y1 = finding({ id: 'y1', issue: 'Y', line: 18, text: 'other requirement' });
    const x2 = finding({ id: 'x2', issue: 'X', line: 18, text: 'quoted requirement' });
    should(evaluateBreaker(input([[x1, y1], [x2], [x2]]))?.reasons).eql(['repeat-need']);
    // A brand-new issue reusing X's old line and wording is a different set from {X}.
    const fresh = finding({ id: 'fresh', issue: 'Z', line: 17, text: 'quoted requirement' });
    should(evaluateBreaker(input([[x1], [x1], [fresh]]))).be.null();
  });

  test('2 repeats of one need asks "is the approach wrong?"', () => {
    const trip = evaluateBreaker(input([[a], [b], [a], [a, b]]));
    should(trip?.reasons).containEql('repeat-need');
    should(trip?.message).match(/approach wrong/u);
    should(evaluateBreaker(input([[a], [b], [a]]))).be.null();
  });

  test('a single repeat does not trip the repeat rule', () => {
    should(evaluateBreaker(input([[a], [b], [a]]))).be.null();
    should(evaluateBreaker(input([[a], [a]]))).be.null();
  });

  test('the round cap is 6 by default and can be set', () => {
    should(DEFAULT_ROUNDS.stopAfterRounds).equal(6);
    const distinct = ['a', 'b', 'c', 'd', 'e', 'f'].map(n => [finding({ id: n, file: `src/${n}.ts` })]);
    should(evaluateBreaker(input(distinct.slice(0, 5)))).be.null();
    should(evaluateBreaker(input(distinct))?.reason).equal('round-cap');
    should(evaluateBreaker(input(distinct.slice(0, 2), { roundCap: 2 }))?.reason).equal('round-cap');
  });

  test('2 missed rounds trip it; 1 does not', () => {
    should(evaluateBreaker(input([[a]], { missedRounds: 1 }))).be.null();
    should(evaluateBreaker(input([[a]], { missedRounds: 2 }))?.reason).equal('missed-rounds');
  });

  test('budget used trips at the limit, not before; no budget never trips', () => {
    should(evaluateBreaker(input([[a]], { budget: { used: 2.99, limit: 3 } }))).be.null();
    should(evaluateBreaker(input([[a]], { budget: { used: 3, limit: 3 } }))?.reason).equal('budget-used');
  });

  test('deadline passed trips at the deadline; no deadline never trips', () => {
    should(evaluateBreaker(input([[a]], { deadlineMs: 1_001 }))).be.null();
    should(evaluateBreaker(input([[a]], { deadlineMs: 1_000 }))?.reason).equal('deadline-passed');
  });

  test('every trip offers the owner the same four choices', () => {
    should(evaluateBreaker(input([[a]], { missedRounds: 2 }))?.choices).eql([
      'more-rounds',
      'split',
      'change-spec',
      'drop',
    ]);
    should([...OWNER_CHOICES]).have.length(4);
  });

  test('several reasons are all listed, in the fixed order', () => {
    const trip = evaluateBreaker(input([[a]], { missedRounds: 2, deadlineMs: 5 }));
    should(trip?.reasons).eql(['missed-rounds', 'deadline-passed']);
  });

  test('a nonsense input is refused at the boundary', () => {
    should(BreakerInputSchema.safeParse({ rounds: [], missedRounds: -1, nowMs: 0 }).success).be.false();
    should(BreakerInputSchema.safeParse({ rounds: [], missedRounds: 0, nowMs: 0, roundCap: 0 }).success).be.false();
  });
});
