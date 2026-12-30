import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, workSpecOf } from '../../../contract/index.ts';
import { finishCommand, finishedByHand } from '../../../daemon/lib/work/finish-line.ts';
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

  it('should leave the rounds, a quick task, another kind and a plan built by its merge to their own way', () => {
    should(finishedByHand(job(), false)).be.false();
    const merge = workSpecOf({ version: 1, markdown: '# Lid\n\n## Built check\n\nmerged green\n' });
    for (const task of [job({ triage: triage({ quick: true }) }), job({ kind: 'act' }), job({ spec: merge })])
      should(finishedByHand(task, true)).be.false();
  });
});
