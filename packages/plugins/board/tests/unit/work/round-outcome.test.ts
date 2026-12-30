import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const SHA = 'a'.repeat(40);
const F12 = 'F12' as TaskId;
const approved = (version: number) =>
  workSpecOf({ version, markdown: '## Goal\n\nit is said\n', approved: { via: 'owner', at: NOW, by: 'owner' } });

/** F12, a make task at work with spec version 2 approved, held by `lead`. */
const make = (work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F12',
    owner: 'lead',
    assignee: 'lead',
    work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }), spec: approved(2), ...work },
    ...over,
  });

const refusal = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('a judged pass is kept, and moves no task', () => {
  it('should keep the commit and the spec version it was judged under, and leave the task as it stands', async () => {
    for (const stage of ['work', 'built', 'spec'] as const) {
      const world = workWorld([make({ stage })]);
      const before = JSON.stringify(world.store.cards.get(F12));

      await world.rounds.passed(F12, { sha: SHA, specVersion: 2 });
      await world.rounds.passed(F12, { sha: SHA, specVersion: 2 });

      should(world.reviews.rows.get(F12)).containEql({ specVersion: 2, sha: SHA });
      should(JSON.stringify(world.store.cards.get(F12))).equal(before);
    }
  });

  it('should refuse a pass for another spec version, or for a plan nobody said yes to, and keep nothing', async () => {
    const world = workWorld([make()]);
    const bare = workWorld([make({ spec: workSpecOf({ version: 2, markdown: '## Goal\n\nx\n' }) })]);

    const older = await refusal(world.rounds.passed(F12, { sha: SHA, specVersion: 1 }));
    const unread = await refusal(bare.rounds.passed(F12, { sha: SHA, specVersion: 2 }));

    should(older.message).containEql('judged spec version 1').and.containEql('holds version 2');
    should(unread.message).containEql('no approved spec');
    should([world.reviews.rows.get(F12), bare.reviews.rows.get(F12)]).eql([undefined, undefined]);
  });

  it('should refuse a task that is no make task, one that is not there, and a pass it cannot read', async () => {
    const world = workWorld([make({ kind: 'act' }, { id: 'F14' }), make()]);
    const pass = { sha: SHA, specVersion: 2 };

    should((await refusal(world.rounds.passed('F14' as TaskId, pass))).message).containEql('only a make task');
    should((await refusal(world.rounds.passed('F99' as TaskId, pass))).code).equal('not-found');
    should((await refusal(world.rounds.passed(F12, { ...pass, sha: 'nope' } as never))).code).equal('invalid');
  });
});
