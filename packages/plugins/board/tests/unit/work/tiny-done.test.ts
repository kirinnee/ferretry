import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { OwnItem } from '../../../daemon/lib/work/job-result.ts';
import type { RealChange } from '../../../daemon/lib/work/real-change.ts';
import { isToldOnItsItem, toldAtWork, workBegan, workIsThere } from '../../../daemon/lib/work/tiny-done.ts';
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

describe('which task it is said of', () => {
  it('should be his own tiny ask at work, and no other', () => {
    should(isToldOnItsItem(task())).be.true();
    should(isToldOnItsItem(task({ stage: 'stalled', resumeTo: 'work' }))).be.true();
    should(isToldOnItsItem(task({ stage: 'stalled', resumeTo: 'spec' }))).be.false();
    should(isToldOnItsItem(task({ triage: triage({ size: 'small' }) }))).be.false();
    should(isToldOnItsItem(task({ triage: triage({ size: 'tiny' }) }))).be.false();
    should(isToldOnItsItem(task({ stage: 'built' }))).be.false();
    should(isToldOnItsItem(task({ doneSignalledAt: T(3) }))).be.false();
    should(isToldOnItsItem(task({}, { parent: { id: 'F9' } }))).be.false();
    should(isToldOnItsItem(task({}, { askedBy: 'ferret' }))).be.false();
    for (const kind of ['watch', 'find-out', 'act']) should(isToldOnItsItem(task({ kind }))).be.false();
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
    /** What happens once while the task is read. */
    meanwhile: undefined as (() => Promise<void>) | undefined,
    held: [ID] as TaskId[],
    items: [item()] as OwnItem[],
    change: read(),
    watched: [] as readonly string[],
    unread: false,
    asked: [] as string[],
    takes: true,
    told: [] as [TaskId, number][],
    /** Its lead was asked just now whether it is still tiny. */
    outgrown: false,
    atWork: [] as Task[],
    fails: false,
    warned: [] as string[],
  };
  const ports: TinyDonePorts = {
    get: async () => {
      const read = world.task;
      const { meanwhile } = world;
      world.meanwhile = undefined;
      await meanwhile?.();
      return read;
    },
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
    outgrown: async () => world.outgrown,
    sayNotCommitted: async each => {
      world.asked.push(each.id);
      return world.takes;
    },
    told: async (each, round) => void world.told.push([each.id, round]),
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

describe('a tiny task whose result is told', () => {
  it('should be told once he has the result, the commit is there and its ferret is quiet (02a as it was)', async () => {
    const { world, service, turn } = rig();
    await turn();
    should(world.told).eql([[ID, 1]]);
    await service.tidy();
    should(world.told).have.length(1);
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
    should(world.told).eql([]);
    world.items = [{ ...(read as OwnItem), at: T(5) }];
    await turn();
    should(world.told).eql([[ID, 99]]);
  });
  it('should wait for the quiet half minute, and while its ferret works on', async () => {
    const { world, service } = rig();
    await service.turnEnded('nova');
    await service.tidy();
    should(world.told).eql([]);
    world.working = true;
    world.now += 60_000;
    await service.tidy();
    should(world.told).eql([]);
    world.working = false;
    await service.tidy();
    should(world.told).eql([[ID, 1]]);
  });
  it('should ask about the commit first, and end when he left it', async () => {
    const { world, turn } = rig();
    world.change = UNCOMMITTED;
    world.items = [item({ offersCommit: false })];
    await turn();
    should(world.asked).eql(['A2']);
    should(world.told).eql([]);
    world.items = [item({ gotIt: false })];
    await turn();
    should(world.told).eql([]);
    world.items = [item({ gotIt: false, open: false, answered: 'left' })];
    await turn();
    should(world.asked).have.length(1);
    should(world.told).eql([[ID, 1]]);
  });
  it('should say nothing in the turn its lead was asked whether it is still tiny, and after the next one', async () => {
    const { world, turn } = rig();
    world.outgrown = true;
    await turn();
    should(world.told).eql([]);
    world.outgrown = false;
    await turn();
    should(world.told).eql([[ID, 1]]);
  });
  it('should end when the item takes no question any more', async () => {
    const { world, turn } = rig();
    world.change = UNCOMMITTED;
    world.takes = false;
    await turn();
    should(world.told).eql([[ID, 1]]);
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
    should(world.told).eql([]);
  });
  it('should look again when a turn ended while the look of the one before still read the task', async () => {
    const { world, service, turn } = rig();
    const now = world.task;
    world.task = undefined;
    world.meanwhile = async () => {
      world.task = now;
      await service.turnEnded('nova');
    };
    await turn();
    should(world.told).eql([]);
    world.now += 31_000;
    await service.tidy();
    should(world.told).have.length(1);
  });
  it('should ask again when git had no time, and after a failure', async () => {
    const { world, service, turn } = rig();
    world.change = { kind: 'later', why: 'git took too long' };
    await turn();
    world.fails = true;
    await service.tidy();
    should(world.warned).have.length(1);
    should(world.told).eql([]);
    world.fails = false;
    world.change = read();
    await service.tidy();
    should(world.told).eql([[ID, 1]]);
  });
  it('should stay while a watch runs on it or nobody can say, after a start too, and end once none does', async () => {
    const { world, service } = rig();
    world.atWork = [task()];
    world.unread = true;
    await service.tidy();
    world.unread = false;
    world.watched = [ID];
    await service.tidy();
    should(world.told).eql([]);
    world.watched = ['F2'];
    await service.tidy();
    should(world.told).eql([[ID, 1]]);
  });
  it('should look once after a start at what was left at work', async () => {
    const { world, service } = rig();
    world.fails = true;
    await service.tidy();
    should(world.warned).have.length(1);
    world.fails = false;
    world.atWork = [task(), task({ stage: 'built' }, { id: 'F3' })];
    await service.tidy();
    should(world.told).eql([[ID, 1]]);
  });
});
