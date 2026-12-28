import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, workSpecOf } from '../../../contract/index.ts';
import { doneButAtWork, finishCommand, finishedByHand } from '../../../daemon/lib/work/finish-line.ts';
import type { ReviewStanding } from '../../../daemon/lib/work/review-gate.ts';
import { boardTask } from '../../support/board.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const job = (over: Partial<Task['work']> = {}): Task =>
  boardTask({
    id: 'F12',
    work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }), spec: APPROVED_SPEC, ...over } as never,
  });
const WITHOUT: readonly ReviewStanding[] = [{ kind: 'off' }, { kind: 'no-loop' }];

describe('how a planned job ends when no rounds build it', () => {
  it('should name the one command, with Loops off and with no loop decided', () => {
    should(finishCommand({ id: 'F12' } as never)).equal('`fy task stage F12 built --reason "<what you checked>"`');
    for (const standing of WITHOUT)
      should(doneButAtWork(job(), standing)).equal(
        'when it is built and checked, finish it with `fy task stage F12 built --reason "<what you checked>"`',
      );
  });

  it('should leave the rounds, a quick task, another kind and a plan built by its merge to their own way', () => {
    const others: readonly ReviewStanding[] = [
      { kind: 'none' },
      { kind: 'passed', specVersion: 1 },
      { kind: 'unreadable' },
      { kind: 'merge-built', merged: false, noLoop: true },
    ];
    for (const standing of others) should(doneButAtWork(job(), standing)).be.null();
    const merge = workSpecOf({ version: 1, markdown: '# Lid\n\n## Built check\n\nmerged green\n' });
    for (const task of [job({ triage: triage({ quick: true }) }), job({ kind: 'act' }), job({ spec: merge })]) {
      should(finishedByHand(task, true)).be.false();
      for (const standing of WITHOUT) should(doneButAtWork(task, standing)).be.null();
    }
    should(finishedByHand(job(), false)).be.false();
  });

  it('should say nothing of a job that has no plan (it is told to write one) or is past work', () => {
    for (const standing of WITHOUT) {
      should(doneButAtWork(job({ spec: undefined }), standing)).be.null();
      should(doneButAtWork(job({ stage: 'built' }), standing)).be.null();
    }
  });
});
