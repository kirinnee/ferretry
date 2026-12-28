import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { OwnItem } from '../../../daemon/lib/work/job-result.ts';
import type { RealChange } from '../../../daemon/lib/work/real-change.ts';
import { endsByItself, toldAtWork, workBegan, workIsThere } from '../../../daemon/lib/work/tiny-done.ts';
import { type TinyDonePorts, TinyDoneService } from '../../../daemon/lib/work/tiny-done-service.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const T = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const FERRET = { kind: 'ferret', name: 'Nova', ferret: 'nova' } as const;
const ID = 'F1' as TaskId;
const event = (more: object, minute: number) => ({ ...more, at: T(minute), actor: FERRET, seq: minute }) as never;
/** His own tiny ask, triaged and at work since :01. */
const task = (work: object = {}, more: object = {}): Task =>
  workTask(
    { stage: 'work', triage: triage({ size: 'tiny', quick: true }), ...work } as never,
    {
      ...{
        id: ID,
        title: 'Say one day ago',
        owner: 'nova',
        assignee: null,
        parent: null,
        askedBy: 'person',
        createdAt: T(0),
      },
      history: [
        event({ type: 'triaged' }, 0),
        event({ type: 'staged', from: null, to: 'work', reason: null, lane: null }, 1),
      ],
      ...more,
    } as never,
  );
const item = (more: Partial<OwnItem> = {}): OwnItem => ({
  ...{ id: 'A2', words: 'Finished: Committed.', offersCommit: true, tasks: [], at: T(2), open: true, gotIt: true },
  ...more,
});
const read = (more: Partial<Extract<RealChange, { kind: 'read' }>> = {}): RealChange => ({
  ...{ kind: 'read', commits: ['c'.repeat(40)], files: [], uncommitted: [], others: [] },
  ...more,
});
const UNCOMMITTED = read({ commits: [], uncommitted: ['src/ago.js'] });

describe('which task ends by itself', () => {
  it('should be his own tiny ask at work, and no other', () => {
    should(endsByItself(task())).be.true();
    should(endsByItself(task({ stage: 'stalled', resumeTo: 'work' }))).be.true();
    should(endsByItself(task({ stage: 'stalled', resumeTo: 'spec' }))).be.false();
    should(endsByItself(task({ triage: triage({ size: 'small' }) }))).be.false();
    should(endsByItself(task({ triage: triage({ size: 'tiny' }) }))).be.false();
    should(endsByItself(task({ stage: 'built' }))).be.false();
    should(endsByItself(task({ doneSignalledAt: T(3) }))).be.false();
    should(endsByItself(task({}, { parent: { id: 'F9' } }))).be.false();
    should(endsByItself(task({}, { askedBy: 'ferret' }))).be.false();
    for (const kind of ['watch', 'find-out', 'act']) should(endsByItself(task({ kind }))).be.false();
  });
  it('should count its work from the last time it was at work', () => {
    should(workBegan(task())).equal(T(1));
    should(workBegan({ createdAt: T(0), history: [] })).equal(T(0));
  });
});

describe('what its ferret told', () => {
  const told = (items: readonly OwnItem[], alone = true) => toldAtWork(ID, T(1), items, alone);
  it('should be the item of this work, or the one that names the task', () => {
    should(told([item()])).have.property('id', 'A2');
    should(told([item({ tasks: ['F1'], at: T(0) })], false)).have.property('id', 'A2');
    should(told([item({ gotIt: false, open: false, answered: 'left' })])).have.property('id', 'A2');
  });
  it('should be nothing for another task, an older item, or one that names none when there are two tasks', () => {
    should(told([])).be.undefined();
    should(told([item({ tasks: ['F2'] })])).be.undefined();
    should(told([item({ at: T(0) })])).be.undefined();
    should(told([item()], false)).be.undefined();
    should(told([item({ gotIt: false, open: false })])).be.undefined();
  });
  it('should wait while anything about it is open for him', () => {
    should(told([item({ gotIt: false })])).equal('waits');
    should(told([item(), item({ id: 'A3', gotIt: false })])).equal('waits');
    // With two tasks nobody knows which one a question without a name is about: it holds both.
    should(told([item({ tasks: ['F1'] }), item({ id: 'A3', gotIt: false })], false)).equal('waits');
  });
});

describe('whether the work is there', () => {
  it('should be read from git', () => {
    should(workIsThere(item(), read())).be.true();
    should(workIsThere(item(), UNCOMMITTED)).be.true();
    should(workIsThere(item(), read({ commits: [] }))).be.false();
    should(workIsThere(item(), read({ commits: [], uncommitted: ['.worktrees/x/'] }))).be.false();
    should(workIsThere(item(), { kind: 'unread', lacks: 'git', why: 'no git' })).be.false();
  });
  it('should need the commit after he pressed Commit it', () => {
    should(workIsThere(item({ answered: 'commit' }), UNCOMMITTED)).be.false();
    should(workIsThere(item({ answered: 'commit' }), read())).be.true();
  });
});

const rig = () => {
  const world = {
    task: task() as Task | undefined,
    now: Date.parse(T(5)),
    working: false,
    held: [ID] as TaskId[],
    items: [item()] as OwnItem[],
    change: read(),
    watched: [] as readonly string[],
    unread: false,
    asked: [] as string[],
    takes: true,
    finished: [] as TaskId[],
    /** When its ferret is asked whether it is still tiny: after a turn, or only right before the end. */
    outgrown: undefined as 'after-turn' | 'at-done' | undefined,
    atWork: [] as Task[],
    fails: false,
    warned: [] as string[],
  };
  const ports: TinyDonePorts = {
    get: async () => world.task,
    atWork: async () => {
      if (world.fails) throw new Error('the board is busy');
      return world.atWork;
    },
    heldBy: async () => world.held,
    now: () => world.now,
    working: async () => world.working,
    own: async () => {
      if (world.fails) throw new Error('asks is down');
      return world.items;
    },
    watched: async () => {
      if (world.unread) throw new Error('nobody can say');
      return world.watched;
    },
    change: async () => world.change,
    outgrown: async (_id, atDone) => world.outgrown === (atDone ? 'at-done' : 'after-turn'),
    sayNotCommitted: async each => {
      world.asked.push(each.id);
      return world.takes;
    },
    finish: async id => void world.finished.push(id),
    warn: message => void world.warned.push(message),
  };
  const service = new TinyDoneService(ports);
  const turn = async () => {
    await service.turnEnded('nova');
    world.now += 31_000;
    await service.tidy();
  };
  return { world, service, turn };
};

describe('a tiny task that ends by itself', () => {
  it('should be done once he has the result, the commit is there and its ferret is quiet (02a as it was)', async () => {
    const { world, service, turn } = rig();
    await turn();
    should(world.finished).eql([ID]);
    await service.tidy();
    should(world.finished).have.length(1);
  });
  it('should not end on the result he read before it went back from done: he has to see the new one', async () => {
    const { world, turn } = rig();
    const by = { kind: 'ferret', ferret: 'nova', name: 'nova' };
    const moved = (seq: number, at: string, from: string, to: string) => ({
      ...{ seq, at, actor: by, type: 'staged', from, to, reason: 'the wrong folder', lane: 'doing' },
    });
    const held = world.task as Task;
    const [read] = world.items;
    world.task = {
      ...held,
      history: [
        ...held.history,
        moved(98, T(4), 'work', 'done'),
        moved(99, T(4), 'done', 'work'),
      ] as unknown as Task['history'],
    };
    await turn();
    should(world.finished).eql([]);
    world.items = [{ ...(read as OwnItem), at: T(5) }];
    await turn();
    should(world.finished).eql([ID]);
  });
  it('should wait for the quiet half minute, and while its ferret works on', async () => {
    const { world, service } = rig();
    await service.turnEnded('nova');
    await service.tidy();
    should(world.finished).eql([]);
    world.working = true;
    world.now += 60_000;
    await service.tidy();
    should(world.finished).eql([]);
    world.working = false;
    await service.tidy();
    should(world.finished).eql([ID]);
  });
  it('should ask about the commit first, and end when he left it', async () => {
    const { world, turn } = rig();
    world.change = UNCOMMITTED;
    world.items = [item({ offersCommit: false })];
    await turn();
    should(world.asked).eql(['A2']);
    should(world.finished).eql([]);
    world.items = [item({ gotIt: false })];
    await turn();
    should(world.finished).eql([]);
    world.items = [item({ gotIt: false, open: false, answered: 'left' })];
    await turn();
    should(world.asked).have.length(1);
    should(world.finished).eql([ID]);
  });
  it('should not end in the turn its ferret was asked whether it is still tiny, and end after the next one', async () => {
    for (const when of ['after-turn', 'at-done'] as const) {
      const { world, turn } = rig();
      world.outgrown = when;
      await turn();
      should(world.finished).eql([]);
      world.outgrown = undefined;
      await turn();
      should(world.finished).eql([ID]);
    }
  });
  it('should end when the item takes no question any more', async () => {
    const { world, turn } = rig();
    world.change = UNCOMMITTED;
    world.takes = false;
    await turn();
    should(world.finished).eql([ID]);
  });
  it('should stay where it is without a result, with two tasks, or when git shows no work', async () => {
    const { world, turn } = rig();
    world.items = [];
    await turn();
    world.items = [item()];
    world.held = [ID, 'F2' as TaskId];
    await turn();
    world.held = [ID];
    world.change = read({ commits: [] });
    await turn();
    world.task = undefined;
    await turn();
    should(world.finished).eql([]);
  });
  it('should ask again when git had no time, and after a failure', async () => {
    const { world, service, turn } = rig();
    world.change = { kind: 'later', why: 'git took too long' };
    await turn();
    world.fails = true;
    await service.tidy();
    should(world.warned).have.length(1);
    should(world.finished).eql([]);
    world.fails = false;
    world.change = read();
    await service.tidy();
    should(world.finished).eql([ID]);
  });
  it('should stay while a watch runs on it or nobody can say, after a start too, and end once none does', async () => {
    const { world, service } = rig();
    world.atWork = [task()];
    world.unread = true;
    await service.tidy();
    world.unread = false;
    world.watched = [ID];
    await service.tidy();
    should(world.finished).eql([]);
    world.watched = ['F2'];
    await service.tidy();
    should(world.finished).eql([ID]);
  });
  it('should look once after a start at what was left at work', async () => {
    const { world, service } = rig();
    world.fails = true;
    await service.tidy();
    should(world.warned).have.length(1);
    world.fails = false;
    world.atWork = [task(), task({ stage: 'built' }, { id: 'F3' })];
    await service.tidy();
    should(world.finished).eql([ID]);
  });
});
