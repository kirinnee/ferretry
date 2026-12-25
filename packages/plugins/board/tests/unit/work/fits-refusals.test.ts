/**
 * What a yes does when the Board refuses one of its writes: that one is told in a plain sentence, and nothing is said to be done that was
 * not. And the small paths beside it: the whole open-work list, a task that is gone, a plan that cannot be judged, a loop answer with no loops.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  FITS_SECTION,
  type Task,
  type TaskActionRequest,
  type TaskId,
  type TriageRecord,
  type WorkBlock,
  requiredSections,
  triageDepth,
} from '../../../contract/index.ts';
import type { FitsLine } from '../../../contract/work/fits.ts';
import { OPEN_WORK_LIMITS } from '../../../contract/work/open-work.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { FitsApply } from '../../../daemon/lib/work/fits-apply.ts';
import { FitsGate } from '../../../daemon/lib/work/fits-gate.ts';
import { MemoryBoardStore, boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const F1 = 'F1' as TaskId;
const NO = new BoardError('invalid', 'the Board says no');

const task = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({ id: id as TaskId, title: `Task ${id}`, work: { kind: 'make', stage: 'plans', ...work }, ...over });

const waitsFor = (id: string): Pick<Task, 'dependsOn'> => ({
  dependsOn: [{ task: { id: id as TaskId }, until: 'shipped' }],
});

const line = (kind: FitsLine['kind'], named?: string): FitsLine => ({
  kind,
  why: 'the same screen',
  byFerretry: false,
  ...(named === undefined ? {} : { task: named }),
});

/** The yes over `tasks` (the first is the plan's own), on a Board that refuses the one write `refused` names (`F9 drop`). */
const yes = async (
  tasks: readonly [Task, ...Task[]],
  lines: readonly FitsLine[],
  refused?: string,
  error: Error = NO,
) => {
  const writes: string[] = [];
  const host = {
    act: async (id: TaskId, request: TaskActionRequest) => {
      const write = `${id} ${request.action}`;
      if (write === refused) throw error;
      writes.push(write);
    },
  };
  const applied = await new FitsApply(new MemoryBoardStore(tasks), host).apply(tasks[0], lines, OWNER, 'answer-1');
  return { ...applied, writes };
};

describe('a yes the Board writes only in part', () => {
  it('should say a task could not become a part, and leave the other task alone', async () => {
    const said = await yes([task('F1'), task('F12')], [line('joins', 'F12')], 'F1 reparent');
    should(said.done).eql([]);
    should(said.left).eql(['&F1 could not become a part of &F12: the Board says no']);
    // The words stand on the plan's own task; &F12 hears of no part it did not get.
    should(said.writes).eql(['F1 note']);
  });

  it('should say a part could not wait for the task being built, in plain words when the reason is no refusal', async () => {
    const said = await yes(
      [task('F1'), task('F12', { stage: 'work' }, { assignee: 'builder' })],
      [line('joins', 'F12')],
      'F1 depend',
      new Error('disk I/O error at /somewhere'),
    );
    should(said.done).eql(['&F1 is now a part of &F12']);
    should(said.left).eql(['&F1 could not wait for &F12: the Board could not write it']);
  });

  it('should not close the old task while the new one still waits for it', async () => {
    const said = await yes([task('F1', {}, waitsFor('F9')), task('F9')], [line('replaces', 'F9')], 'F1 undepend');
    should(said.done).eql([]);
    should(said.left).eql(['&F1 still waits for &F9, so it was not closed: the Board says no']);
    should(said.writes).not.containEql('F9 drop');
  });

  it('should say the old task could not be closed, and move nobody who waits for it', async () => {
    const said = await yes(
      [task('F1'), task('F9'), task('F3', {}, waitsFor('F9'))],
      [line('replaces', 'F9')],
      'F9 drop',
    );
    should(said.done).eql([]);
    should(said.left).eql(['&F9 could not be closed: the Board says no']);
    should(said.writes).eql(['F1 note']);
  });

  it('should name the task that still waits for the closed one', async () => {
    const said = await yes(
      [task('F1'), task('F9'), task('F3', {}, waitsFor('F9'))],
      [line('replaces', 'F9')],
      'F3 depend',
    );
    should(said.done).eql(['&F9 is closed: &F1 replaces it']);
    should(said.left).eql(['&F3 still waits for &F9: the Board says no']);
    // Its old wait is not taken out either: it would wait for nothing.
    should(said.writes).not.containEql('F3 undepend');
  });

  it('should do nothing for a line that names no task, and say so', async () => {
    const joins = await yes([task('F1')], [line('joins')]);
    should(joins.left).eql(['&? is gone: not joined']);
    const replaces = await yes([task('F1')], [line('replaces')]);
    should(replaces.left).eql(['&? is gone: not replaced']);
    should([...joins.done, ...replaces.done]).eql([]);
  });
});

describe('the whole open-work list', () => {
  it('should cut a long list, and give every line when all are asked for', async () => {
    const count = OPEN_WORK_LIMITS.maxLines + 5;
    const others = Array.from({ length: count }, (_, index) => task(`F${String(index + 2)}`));
    const subject = task('F1');
    const gate = new FitsGate(new MemoryBoardStore([subject, ...others]));
    should((await gate.list(subject)).cut).be.above(0);
    const all = await gate.list(subject, { all: true });
    should(all.lines).have.length(count);
    should(all.cut).equal(0);
  });
});

describe('a plan and the tasks behind it', () => {
  const plan = (record: TriageRecord, over: Readonly<Record<string, string>>): string => {
    const required = requiredSections(record.kind, triageDepth(record));
    return [
      '# Spec',
      ...[...required, ...Object.keys(over).filter(name => !required.includes(name))].flatMap(name => [
        `## ${name}`,
        over[name] ?? (name === 'Decisions' ? '- keep it as it is [rule]' : 'something said'),
        '',
      ]),
    ].join('\n');
  };
  const atSpec = (record: TriageRecord): Task =>
    boardTask({
      askedBy: 'person',
      work: { kind: 'make', stage: 'spec', triage: record, topic: { ferret: 'lead', id: 'A7' } },
    });

  it('should promise nothing about a task that is gone when the owner is asked', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), task('F2')]);
    // F2 is open when the plan is judged and is gone when the item is written.
    world.store.many = async () => [];
    await world.spec.write(F1, { markdown: plan(record, { [FITS_SECTION]: '- joins &F2: the same screen' }) }, LEAD);
    const fits = world.raised.approvals[0]?.fits ?? '';
    should(fits).containEql('- joins a task no longer on the board: the same screen');
    should(fits).not.containEql('Your yes also:');
  });

  it('should pass on a fault that is no refusal of the plan, and store nothing', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], {
      roundsInUse: true,
      get repository(): string {
        throw new Error('the projects cannot be read');
      },
    });
    const markdown = plan(record, {
      'Done when': '- G1: a name in use',
      'Built check': '- check: lint (proves G1)',
    });
    await should(world.spec.write(F1, { markdown }, LEAD)).rejectedWith('the projects cannot be read');
    should(world.store.cards.get(F1)?.work?.spec).equal(undefined);
  });

  it('should refuse a loop answer where there is no loop to decide', async () => {
    const world = workWorld([atSpec(triage())]);
    const refused = { code: 'invalid', message: 'there is no loop decision to make here' };
    await should(world.work.triage(F1, {}, OWNER)).rejectedWith(refused);
    await should(world.work.triage(F1, { loop: { answer: 'no', why: 'a typo' } }, OWNER)).rejectedWith(refused);
  });
});
