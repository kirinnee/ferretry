import { describe, it } from 'bun:test';
import should from 'should';
import {
  CLEAN_UP_PASS_REFUSALS,
  CleanUpPassRequestSchema,
  END_LEFT_REASONS,
  END_OUTSIDE_MAX_PROCESSES,
  END_OUTSIDE_REFUSALS,
  EndAnswerRequestSchema,
  EndAnswerResultSchema,
  EndOutsideRequestSchema,
  EndOutsideResultSchema,
  TerminalsEndpoints,
} from '../../../contract/index.ts';

const ASK = 'A12';
const proc = (pid: number) => ({ pid, startedAt: '123456' });

describe('end-outside contract: the ferret asks', () => {
  it('takes one line of reason and 1..50 processes with a number and a start', () => {
    should(EndOutsideRequestSchema.safeParse({ reason: 'a stray build', processes: [proc(4242)] }).success).be.true();
    const many = Array.from({ length: END_OUTSIDE_MAX_PROCESSES + 1 }, (_, i) => proc(i + 2));
    should(EndOutsideRequestSchema.safeParse({ reason: 'x', processes: many }).success).be.false();
    should(EndOutsideRequestSchema.safeParse({ reason: 'x', processes: [] }).success).be.false();
  });

  it('refuses a reason with a line break, a control sign or no text, and a pid of 1 or less', () => {
    for (const reason of ['two\nlines', 'bell\u0007', '   ', '']) {
      should(EndOutsideRequestSchema.safeParse({ reason, processes: [proc(10)] }).success).be.false();
    }
    should(EndOutsideRequestSchema.safeParse({ reason: 'x', processes: [proc(1)] }).success).be.false();
    should(EndOutsideRequestSchema.safeParse({ reason: 'x', processes: [proc(0)] }).success).be.false();
  });

  it('takes no command line, path or other field', () => {
    should(
      EndOutsideRequestSchema.safeParse({ reason: 'x', processes: [{ ...proc(9), cmdline: 'a b' }] }).success,
    ).be.false();
    should(EndOutsideRequestSchema.safeParse({ reason: 'x', processes: [proc(9)], force: true }).success).be.false();
  });

  it('a start is a decimal number only', () => {
    should(
      EndOutsideRequestSchema.safeParse({ reason: 'x', processes: [{ pid: 9, startedAt: '12 34' }] }).success,
    ).be.false();
    should(
      EndOutsideRequestSchema.safeParse({ reason: 'x', processes: [{ pid: 9, startedAt: '' }] }).success,
    ).be.false();
  });

  it('names seven refusals and no KILL anywhere in the contract', () => {
    should([...END_OUTSIDE_REFUSALS]).eql([
      'never-list',
      'too-many',
      'gone',
      'not-outside',
      'already-asked',
      'no-groups',
      'unplaced',
    ]);
    should(END_LEFT_REASONS.join(' ')).not.match(/kill/u);
    should(JSON.stringify(Object.keys(TerminalsEndpoints))).not.match(/kill/iu);
    should(
      EndOutsideResultSchema.safeParse({ result: 'refused', why: 'no-groups', sentence: 'No groups here.' }).success,
    ).be.true();
  });
});

describe('end-outside contract: the answer', () => {
  it('a yes carries the ask, the revision the person read and the ids the card listed', () => {
    should(
      EndAnswerRequestSchema.safeParse({ ask: ASK, revision: 3, covers: ['p1', 'p2'], yes: true }).success,
    ).be.true();
    should(EndAnswerRequestSchema.safeParse({ ask: ASK, revision: 0, covers: ['p1'], yes: true }).success).be.false();
    should(EndAnswerRequestSchema.safeParse({ ask: ASK, revision: 3, covers: [], yes: true }).success).be.false();
    should(EndAnswerRequestSchema.safeParse({ ask: ASK, revision: 3, covers: ['x1'], yes: true }).success).be.false();
  });

  it('an ended answer separates ended, gone, changed and left with a reason', () => {
    const answer = {
      result: 'ended',
      ended: ['p1'],
      gone: ['p2'],
      changed: ['p3'],
      left: [{ id: 'p4', why: 'still-running' }],
    };
    should(EndAnswerResultSchema.safeParse(answer).success).be.true();
    should(EndAnswerResultSchema.safeParse({ ...answer, left: [{ id: 'p4', why: 'killed' }] }).success).be.false();
  });

  it('the wrong route answers with the right one named', () => {
    should(
      EndAnswerResultSchema.safeParse({
        result: 'wrong-route',
        needs: 'terminal',
        sentence: 'Use the own-program route.',
      }).success,
    ).be.true();
  });
});

describe('end-outside contract: the pass', () => {
  it('is a moment, never a word; the ticks default to off', () => {
    const parsed = CleanUpPassRequestSchema.parse({ until: '2026-12-25T02:15:00.000Z' });
    should(parsed.otherFerrets).be.false();
    should(parsed.named).eql([]);
    should(CleanUpPassRequestSchema.safeParse({ until: 'midnight' }).success).be.false();
  });

  it('names its four refusals', () => {
    should([...CLEAN_UP_PASS_REFUSALS]).eql([
      'too-long',
      'past',
      'named-without-tick',
      'own-lead',
      'not-running',
      'lineage-unknown',
      'changed-meanwhile',
    ]);
  });
});

describe('end-outside contract: the routes', () => {
  it('declares these eight rows, with two answer routes', () => {
    const rows = [
      TerminalsEndpoints.endOutside,
      TerminalsEndpoints.endStatus,
      TerminalsEndpoints.endRequests,
      TerminalsEndpoints.answerEnd,
      TerminalsEndpoints.answerEndOwn,
      TerminalsEndpoints.cleanUpPass,
      TerminalsEndpoints.giveCleanUpPass,
      TerminalsEndpoints.takeBackCleanUpPass,
    ].map(row => row.key);
    should(rows).eql([
      'POST /v1/ferrets/:ferretId/end-outside',
      'GET /v1/ferrets/:ferretId/end-outside',
      'GET /v1/end-requests',
      'POST /v1/end-requests/:ask/answer',
      'POST /v1/end-requests/:ask/answer-own',
      'GET /v1/ferrets/:ferretId/clean-up-pass',
      'PUT /v1/ferrets/:ferretId/clean-up-pass',
      'DELETE /v1/ferrets/:ferretId/clean-up-pass',
    ]);
  });
});
