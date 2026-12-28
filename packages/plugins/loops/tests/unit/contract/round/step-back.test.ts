import { describe, test } from 'bun:test';
import should from 'should';
import {
  BreakerInputSchema,
  evaluateBreaker,
  judge,
  JudgeInputSchema,
  stepBackBrief,
  stepBackLine,
  type Finding,
} from '../../../../contract/index.ts';
import { finding, sha } from './support.ts';

/** A need in `file` (or in no file), on its own issue unless one is named. */
const need = (id: string, file: string | undefined, issue?: string): Finding => {
  const base = finding({ id, ...(issue === undefined ? {} : { issue }) });
  const { file: _drop, ...rest } = base;
  return file === undefined ? rest : { ...rest, file };
};

const a = need('a', 'src/a.ts');
const b = need('b', 'src/b.ts');
const c = need('c', 'src/c.ts');

describe('the judge never steps back', () => {
  const HEAD = sha('b');
  const ready = (over: Record<string, unknown> = {}) =>
    JudgeInputSchema.parse({
      headSha: HEAD,
      requiredChecks: ['unit'],
      openNeeds: [c],
      checks: [{ name: 'unit', sha: HEAD, status: 'pass' }],
      goals: [{ id: 'G1', provedOn: HEAD }],
      expectedReviewers: ['sol'],
      verdicts: [{ reviewer: 'sol', sha: HEAD, verdict: 'blocked' }],
      pendingReviewers: [],
      trip: null,
      ...over,
    });
  const trip = evaluateBreaker(BreakerInputSchema.parse({ rounds: [[a], [a], [a]], missedRounds: 0, nowMs: 0 }));

  test('a CHANGES verdict is another round, in whatever code paths the needs are (the loop no longer asks for a design review)', () => {
    should(judge(ready()).outcome).equal('another-round');
    should(judge(ready({ openNeeds: [a, b, c] })).outcome).equal('another-round');
  });

  test('an old input that still says stepBack is refused: nothing starts a design review any more', () => {
    should(JudgeInputSchema.safeParse({ ...ready(), stepBack: true }).success).equal(false);
  });

  test('the breaker wins: a trip is a stop', () => {
    should(trip).not.be.null();
    should(judge(ready({ trip })).outcome).equal('stop');
  });

  test('a pass is a pass', () => {
    const passing = ready({
      openNeeds: [],
      verdicts: [{ reviewer: 'sol', sha: HEAD, verdict: 'ready' }],
    });
    should(judge(passing)).eql({ outcome: 'pass' });
  });
});

describe('what the fixer and the card are told', () => {
  test('the brief names the decision first and the invariant after it', () => {
    should(stepBackBrief({ decision: 'patch', invariant: 'every write is validated' })).equal(
      'patch: keep the approach, enforce every write is validated',
    );
    should(stepBackBrief({ decision: 'redesign', invariant: 'one owner per row' })).equal(
      'redesign: rebuild around one owner per row',
    );
  });

  test('the card line is the owner’s sentence', () => {
    should(stepBackLine(3, { decision: 'redesign', invariant: 'one owner per row' })).equal(
      'Stepped back after round 3: redesign, invariant: one owner per row',
    );
  });
});
