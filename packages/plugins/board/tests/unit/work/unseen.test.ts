import { describe, it } from 'bun:test';
import should from 'should';
import type { Task } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { reviewRefusal, unreviewedDoneWords } from '../../../daemon/lib/work/review-gate.ts';
import { unseenRead } from '../../../daemon/lib/work/unseen.ts';
import { boardTask } from '../../support/board.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const MONEY = 'Change the price of the paint';
const task = (work: Partial<Task['work']> = {}, over: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F12',
    title: MONEY,
    work: { kind: 'make', stage: 'work', triage: triage(), spec: APPROVED_SPEC, ...work } as never,
    ...over,
  });
const said = (loop: 'yes' | 'no', by: 'owner' | 'ferret'): LoopDecision =>
  ({ loop, by, why: 'said', at: '2026-01-01T00:00:00.000Z' }) as LoopDecision;
const asked = async (
  held: Task,
  over: { loops?: boolean; kept?: LoopDecision | 'unreadable'; others?: readonly Task[] } = {},
): Promise<boolean> =>
  await unseenRead({
    loopsOn: () => over.loops === true,
    kept: async () => over.kept,
    get: async id => over.others?.find(each => each.id === id),
  })(held);

describe('one of the four that nobody else has looked at', () => {
  it('should be asked for a make and an act at work, tiny or not, and for no other wish, kind or stage', async () => {
    should(await asked(task())).be.true();
    should(await asked(task({ kind: 'act' }))).be.true();
    // Triaged tiny by an older build: it has no plan, and it is no word of his.
    should(await asked(task({ triage: triage({ size: 'tiny', quick: true }), spec: undefined }))).be.true();
    should(await asked(task({}, { title: 'Paint the lid' }))).be.false();
    should(await asked(task({ kind: 'find-out' }))).be.false();
    for (const stage of ['spec', 'built', 'done'] as const) should(await asked(task({ stage }))).be.false();
  });

  it('should let the owner’s own word through, and not a ferret’s', async () => {
    should(await asked(task(), { kept: said('no', 'owner') })).be.false();
    should(await asked(task(), { kept: said('no', 'ferret') })).be.true();
    should(await asked(task(), { kept: said('no', 'ferret'), loops: true })).be.true();
    should(await asked(task(), { kept: 'unreadable' })).be.true();
    // "Just do it": at work with no approved plan.
    should(await asked(task({ spec: undefined }))).be.false();
  });

  it('should leave a task to its loop while loops run, and the harm of an emergency to be stopped first', async () => {
    should(await asked(task(), { loops: true })).be.false();
    should(await asked(task(), { loops: true, kept: said('yes', 'ferret') })).be.false();
    should(await asked(task({ triage: triage({ emergency: true }) }))).be.false();
  });

  it('should ask once for a task and its helpers’ parts, and for a part whose task is about something else', async () => {
    const part = task({}, { id: 'F13', parent: { machineId: 'm', id: 'F12' } as never });
    should(await asked(part, { others: [task()] })).be.false();
    should(await asked(part, { others: [task({}, { title: 'Paint the lid' })] })).be.true();
    should(await asked(part, { others: [task({ stage: 'done' })] })).be.true();
    should(await asked(part)).be.true();
  });

  it('should say who finishes it, for built and for done, with no word of a loop or a round', () => {
    const unseen = { kind: 'none', noRounds: 'unseen' } as const;
    const words =
      'nobody else has looked at &F12 yet, so only the owner finishes it. The owner is asked by itself to accept it: ask nothing about it yourself';
    should(reviewRefusal(task(), 'built', unseen)).equal(words);
    should(reviewRefusal(task({ kind: 'act' }), 'done', unseen)).equal(words);
    should(unreviewedDoneWords(task({ kind: 'act' }), unseen)).equal(words);
    should(reviewRefusal(task(), 'spec', unseen)).be.null();
    should(words).not.match(/\b(?:loop|round)/iu);
  });
});
