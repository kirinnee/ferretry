import { describe, test } from 'bun:test';
import should from 'should';
import {
  BreakerInputSchema,
  DEFAULT_ROUND_CAP,
  evaluateBreaker,
  OWNER_CHOICES,
  trackRepeats,
  type Finding,
} from '../../../../contract/index.ts';
import { finding } from './support.ts';

const a = finding({ id: 'a', line: 1 });
const aAgain = finding({ id: 'a2', line: 2, text: 'problem a' });
const b = finding({ id: 'b', file: 'src/b.ts' });

describe('trackRepeats', () => {
  test('a new need has no repeats and starts in the current round', () => {
    should(trackRepeats([[a]], [b])).eql([{ need: b, repeatCount: 0, firstRound: 2 }]);
  });

  test('a need matching an earlier round is a repeat; each round counts once', () => {
    const sameLine = finding({ id: 'a3', line: 1 });
    const t = trackRepeats([[a, sameLine], [sameLine]], [a]);
    should(t[0]?.repeatCount).equal(2);
    should(t[0]?.firstRound).equal(1);
  });

  test('the next case in the same file and lens, same wording, is the same need', () => {
    should(trackRepeats([[a]], [{ ...aAgain, text: a.text }])[0]?.repeatCount).equal(1);
  });

  test('a different lens or file is not a repeat', () => {
    should(trackRepeats([[a]], [finding({ id: 'x', lens: 'rules', line: 1 })])[0]?.repeatCount).equal(0);
    should(trackRepeats([[a]], [finding({ id: 'y', file: 'src/z.ts', line: 1 })])[0]?.repeatCount).equal(0);
  });

  test('round one has nothing earlier', () => {
    should(trackRepeats([], [a])[0]).eql({ need: a, repeatCount: 0, firstRound: 1 });
  });
});

const input = (rounds: readonly (readonly Finding[])[], over: Record<string, unknown> = {}) =>
  BreakerInputSchema.parse({ rounds, missedRounds: 0, nowMs: 1_000, ...over });

describe('evaluateBreaker', () => {
  test('a loop making progress does not trip', () => {
    should(evaluateBreaker(input([[a], [b]]))).be.null();
    should(evaluateBreaker(input([]))).be.null();
  });

  test('the same needs open two rounds trip it', () => {
    const trip = evaluateBreaker(input([[a], [a]]));
    should(trip?.reason).equal('same-needs-open');
  });

  test('two rounds with no needs are not "the same needs open"', () => {
    should(evaluateBreaker(input([[], []]))).be.null();
  });

  test('one need gone and another added is progress, not the same needs', () => {
    should(evaluateBreaker(input([[a], [a, b]]))).be.null();
  });

  test('2 repeats of one need asks "is the approach wrong?"', () => {
    const trip = evaluateBreaker(input([[a], [b], [a], [a, b]]));
    should(trip?.reasons).containEql('repeat-need');
    should(trip?.message.length).be.above(0);
    const only = evaluateBreaker(input([[a], [b], [a], [a]]));
    should(only?.reason).equal('same-needs-open');
    should(only?.reasons).eql(['same-needs-open', 'repeat-need']);
    should(evaluateBreaker(input([[a], [b], [a], [a, b]]))?.message).match(/approach wrong/u);
  });

  test('a single repeat does not trip the repeat rule', () => {
    should(evaluateBreaker(input([[a], [b], [a]]))).be.null();
  });

  test('the round cap defaults to 5 and can be set', () => {
    should(DEFAULT_ROUND_CAP).equal(5);
    const distinct = ['a', 'b', 'c', 'd', 'e'].map(n => [finding({ id: n, file: `src/${n}.ts` })]);
    should(evaluateBreaker(input(distinct.slice(0, 4)))).be.null();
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
