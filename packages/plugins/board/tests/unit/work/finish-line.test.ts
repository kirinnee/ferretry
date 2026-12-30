import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, workSpecOf } from '../../../contract/index.ts';
import { finishCommand, finishedByHand, finishWords } from '../../../daemon/lib/work/finish-line.ts';
import { boardTask } from '../../support/board.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const job = (over: Partial<Task['work']> = {}): Task =>
  boardTask({
    id: 'F12',
    work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }), spec: APPROVED_SPEC, ...over } as never,
  });

describe('how a planned job ends when no rounds build it', () => {
  it('should name the one command where no rounds run', () => {
    should(finishCommand({ id: 'F12' } as never)).equal('`fy task stage F12 built --reason "<what you checked>"`');
    should(finishedByHand(job(), true)).be.true();
  });

  it('should leave the rounds, a quick task and another kind to their own way', () => {
    should(finishedByHand(job(), false)).be.false();
    for (const task of [job({ triage: triage({ quick: true }) }), job({ kind: 'act' })])
      should(finishedByHand(task, true)).be.false();
  });

  it('should send a plan that says "merged green" to its pull request first: the merge moves nothing unless its lead said so', () => {
    const merge = job({ spec: workSpecOf({ version: 1, markdown: '# Lid\n\n## Built check\n\nmerged green\n' }) });
    const command = '`fy task stage F12 built --reason "<what you checked>"`';
    should(finishedByHand(merge, true)).be.true();
    should(finishWords(merge)).equal(
      `Open its pull request and see it merged green, then finish it with ${command}, unless your own \`fy task on-merge\` has moved it by then.`,
    );
    should(finishWords(job())).equal(`When it is built and checked, finish it with ${command}.`);
  });
});
