/**
 * What the owner's yes also does (`daemon/lib/work/fits-apply.ts`): `joins` makes the plan's task a part of another (that task's plan
 * untouched, a task being built is waited for), `replaces` closes a task and moves its waiters, each after a look at the task NOW;
 * what no longer fits is told and left; a replay of the same yes writes nothing twice.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId, WorkBlock } from '../../../contract/index.ts';
import type { FitsLine } from '../../../contract/work/fits.ts';
import type { BoardCaller } from '../../../daemon/lib/board/index.ts';
import { FitsApply } from '../../../daemon/lib/work/fits-apply.ts';
import { boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';

const OWNER: BoardCaller = { kind: 'owner' };

const task = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({ id: id as TaskId, title: `Task ${id}`, work: { kind: 'make', stage: 'plans', ...work }, ...over });

const line = (kind: 'joins' | 'replaces', id: string): FitsLine => ({
  kind,
  task: id,
  why: 'because',
  byFerretry: false,
});

const setup = (others: readonly Task[]) => {
  const world = workWorld([task('F1', { stage: 'spec' }), ...others]);
  const apply = new FitsApply(world.store, world.board);
  const get = (id: string): Task => {
    const found = world.store.cards.get(id as TaskId);
    if (found === undefined) throw new Error(`no task ${id}`);
    return found;
  };
  return { world, apply, get };
};

describe('FitsApply: joins', () => {
  it('makes the task a part of the other, leaves that task’s plan alone and notes it there', async () => {
    const { apply, get } = setup([task('F12')]);
    const before = get('F12').work;
    const applied = await apply.apply(get('F1'), [line('joins', 'F12')], OWNER, 'ans-1');
    should(applied.done).deepEqual(['&F1 is now a part of &F12']);
    should(applied.left).deepEqual([]);
    should(get('F1').parent?.id).equal('F12');
    should(get('F12').work).deepEqual(before);
    should(get('F12').history.some(event => event.type === 'note')).equal(true);
  });

  it('makes the part wait for a task that is being built, so no two ferrets work in one place', async () => {
    const { apply, get } = setup([task('F12', { stage: 'work' }, { assignee: 'builder' })]);
    const applied = await apply.apply(get('F1'), [line('joins', 'F12')], OWNER, 'ans-2');
    should(applied.done.join(' ')).containEql('waits for &F12, which is being built');
    should(get('F1').dependsOn.map(dependency => dependency.task.id)).deepEqual(['F12']);
  });
});

describe('FitsApply: replaces', () => {
  it('closes the task and moves what waited on it to the new task', async () => {
    const { apply, get } = setup([
      task('F9'),
      task('F5', {}, { dependsOn: [{ task: { id: 'F9' as TaskId }, until: 'shipped' }] }),
    ]);
    const applied = await apply.apply(get('F1'), [line('replaces', 'F9')], OWNER, 'ans-3');
    should(applied.done).containEql('&F9 is closed: &F1 replaces it');
    should(get('F9').dropped).not.equal(null);
    should(get('F5').dependsOn.map(dependency => dependency.task.id)).deepEqual(['F1']);
  });

  it('never stops a ferret: a task that started since the plan was written is left alone and told', async () => {
    const { apply, get } = setup([task('F9', { stage: 'work' }, { assignee: 'builder' }), task('F12')]);
    const applied = await apply.apply(get('F1'), [line('replaces', 'F9'), line('joins', 'F12')], OWNER, 'ans-4');
    should(applied.left.join(' ')).containEql('&F9 is being built now: not replaced');
    should(get('F9').dropped).equal(null);
    // The rest of the yes holds.
    should(get('F1').parent?.id).equal('F12');
  });

  it('leaves out a task that finished since, and one that left the project', async () => {
    const { apply, get } = setup([
      task('F9', { stage: 'done' }),
      task('F8', {}, { projectId: '00000000-0000-4000-8000-000000000002' as Task['projectId'] }),
    ]);
    const applied = await apply.apply(get('F1'), [line('replaces', 'F9'), line('joins', 'F8')], OWNER, 'ans-5');
    should(applied.done).deepEqual([]);
    should(applied.left.join(' ')).containEql('&F9 finished since the plan was written');
    should(applied.left.join(' ')).containEql('&F8 is no longer a task of this project');
  });

  it('writes one line on the task saying what was done and what was not, so nobody wonders why a task stays open', async () => {
    const { apply, get } = setup([task('F9'), task('F7', { stage: 'done' })]);
    await apply.apply(get('F1'), [line('replaces', 'F9'), line('joins', 'F7')], OWNER, 'ans-6');
    const notes = get('F1').history.filter(event => event.type === 'note');
    should(notes).have.length(1);
    should(JSON.stringify(notes[0])).containEql('the owner');
    should(JSON.stringify(notes[0])).containEql('not done');
  });

  it('writes nothing twice when the same yes is applied again', async () => {
    const { apply, get } = setup([task('F9'), task('F12')]);
    await apply.apply(get('F1'), [line('replaces', 'F9'), line('joins', 'F12')], OWNER, 'ans-7');
    const first = [get('F1'), get('F9'), get('F12')].map(each => each.history.length);
    await apply.apply(get('F1'), [line('replaces', 'F9'), line('joins', 'F12')], OWNER, 'ans-7');
    should([get('F1'), get('F9'), get('F12')].map(each => each.history.length)).deepEqual(first);
  });

  it('does nothing for a plan with no joins or replaces', async () => {
    const { apply, get } = setup([task('F7')]);
    should(
      await apply.apply(get('F1'), [{ kind: 'waits', task: 'F7', why: 'x', byFerretry: false }], OWNER, 'k'),
    ).deepEqual({
      done: [],
      left: [],
    });
  });
});
