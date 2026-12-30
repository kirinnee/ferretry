import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskCourse, TaskId, WorkBlock } from '../../../contract/index.ts';
import { workSpecOf } from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { readCourse } from '../../../daemon/lib/work/course.ts';
import { boardTask, DIRECTORY, NOW } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const ID = 'F12' as TaskId;
const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const OWNER = { kind: 'owner' } as const;
/** A helper that only holds the card (its lead is `lead`). */
const HELPER = { kind: 'ferret', ferret: 'child' } as const;
const WHY = 'somebody still paints the lid: wait for it';

/** A task a ferret may build alone (a quick one), so that only `board.course` can hold it. */
const task = (work: Partial<WorkBlock> = {}): Task =>
  boardTask({
    id: ID,
    owner: 'lead',
    assignee: 'lead',
    work: { kind: 'make', stage: 'work', triage: triage({ quick: true }), ...work },
  });
const holding = (why = WHY): TaskCourse => ({ holds: async asked => new Map(asked.map(each => [each.task, { why }])) });
const failing: TaskCourse = {
  holds: async () => {
    throw new Error('down');
  },
};
const moved = async (
  sources: readonly TaskCourse[],
  caller: typeof LEAD | typeof OWNER | typeof HELPER = HELPER,
): Promise<string> => {
  const held = { ...task(), assignee: 'child' };
  const world = workWorld([held], { course: readCourse(() => sources), helpers: DIRECTORY });
  try {
    await world.work.move(ID, { stage: 'built' }, caller);
  } catch (error) {
    if (!(error instanceof BoardError)) throw error;
    should(world.store.cards.get(ID)?.work.stage).equal('work');
    return `${error.code}: ${error.message}`;
  }
  return world.store.cards.get(ID)?.work.stage ?? 'gone';
};
/** The same move by the LEAD, which nothing holds: what still holds it is said in the answer. */
const leadMoved = async (sources: readonly TaskCourse[]): Promise<{ stage: string; next: string }> => {
  const world = workWorld([task()], { course: readCourse(() => sources), helpers: DIRECTORY });
  const answer = await world.work.move(ID, { stage: 'built' }, LEAD);
  return { stage: world.store.cards.get(ID)?.work.stage ?? 'gone', next: answer.next ?? '' };
};

describe('what a plugin says of a task it takes part in', () => {
  it('should be nothing at all when no plugin does', async () => {
    const course = readCourse(() => []);
    should(await course.workers(new Set(['a']))).eql([]);
    should(await course.open()).eql([]);
    should(await course.hold(task())).be.undefined();
    should(await moved([])).equal('built');
  });

  it('should hold a helper’s move to built, in the plugin’s own words, and let the owner move it; its lead goes and reads what still holds it', async () => {
    should(await moved([{}, holding()])).equal(`blocked-by: ${WHY}`);
    should(await moved([holding()], OWNER)).equal('built');
    const lead = await leadMoved([{}, holding()]);
    should(lead.stage).equal('built');
    should(lead.next).containEql('Moved without the end of what still runs on it');
  });

  it('should keep the task where it stands when a plugin cannot answer, or answers something else', async () => {
    const unread = /^blocked-by: whether anything still holds &F12 back cannot be read right now/u;
    should(await moved([failing])).match(unread);
    should(await moved([{ holds: async () => new Map([[ID, { why: '' }]]) }])).match(unread);
    // The lead is not held by a plugin that cannot answer: it goes, and the answer says what could not be read.
    should((await leadMoved([failing])).stage).equal('built');
    should((await leadMoved([failing])).next).containEql('Moved without the end of what still runs on it');
  });

  it('should not wait for a plugin that does not answer in time, and stop its clock when one does', async () => {
    const stops: AbortSignal[] = [];
    const sleep = (over: boolean) => async (_ms: number, stop: AbortSignal) => {
      stops.push(stop);
      if (!over) await new Promise(resolve => stop.addEventListener('abort', resolve));
    };
    const hangs: TaskCourse = { holds: async () => await new Promise(() => undefined) };
    await should(readCourse(() => [hangs], sleep(true)).hold(task())).be.rejectedWith('no answer in time');
    should((await readCourse(() => [holding()], sleep(false)).hold(task()))?.why).equal(WHY);
    should(stops.map(stop => stop.aborted)).eql([true, true]);
  });

  it('should ask with the version of the plan that stands', async () => {
    const seen: unknown[] = [];
    const source: TaskCourse = {
      holds: async asked => {
        seen.push(...asked);
        return new Map();
      },
    };
    const spec = workSpecOf({
      version: 3,
      markdown: '## Goal\n\na lid\n',
      approved: { via: 'owner', at: NOW, by: 'o' },
    });
    await readCourse(() => [source]).hold(task({ spec }));
    await readCourse(() => [source]).hold(task());
    should(seen).eql([{ task: ID, planVersion: 3 }, { task: ID }]);
  });

  it('should take the workers and the open tasks of every plugin, and never a part of an answer', async () => {
    const row = { task: ID, ferret: 'a', project: 'shop' };
    const one: TaskCourse = { workers: async () => [row], open: async () => ['F1'] };
    const two: TaskCourse = { workers: async () => [{ ...row, ferret: 'b', open: false }], open: async () => ['F2'] };
    const course = readCourse(() => [one, {}, two]);
    should(await course.workers(new Set())).eql([row, { ...row, ferret: 'b', open: false }]);
    should(await course.open()).eql(['F1', 'F2']);
    const broken = readCourse(() => [one, { workers: async () => [{ task: 'no id' } as never] }]);
    await should(broken.workers(new Set())).be.rejected();
  });
});
