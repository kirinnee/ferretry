import { describe, expect, test } from 'bun:test';
import type { AgendaRead, TopicRead } from '@ferretry/core-asks/contract/v2';
import {
  SPLIT_YES,
  type BoardChangedEvent,
  type NonCardBlock,
  type Task,
  splitAgendaTitle,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../../../daemon/lib/board/index.ts';
import type { OpenAgenda } from '../../../daemon/lib/work/decision-cards.ts';
import { TopicsService, type TopicsAsks, topicAskOf } from '../../../daemon/lib/work/topics-service.ts';
import { MemoryBoardStore, NAMES, NOW, PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const A1 = { ferret: 'lead', id: 'A1' };
const owner: BoardCaller = { kind: 'owner' };
const lead: BoardCaller = { kind: 'ferret', ferret: 'lead' };

const topic = (id: string, title: string, over: Partial<TopicRead> = {}): TopicRead =>
  ({
    id,
    etag: `${id}.v1`,
    state: 'open',
    lead: 'lead',
    topic: { title, premise: 'p', context: '', tabs: [] },
    agendas: [],
    ...over,
  }) as never;

const yes = (title: string, tasks: string[], topicId = 'A1', over: Partial<AgendaRead> = {}): AgendaRead =>
  ({
    id: 'A5',
    etag: 'A5.v2',
    state: 'answered',
    waiting: 'owner',
    topic: topicId,
    closedAs: 'answered',
    action: { type: 'got-it' },
    agenda: {
      title,
      topic: topicId,
      premise: 'p',
      context: '',
      whereWeAre: 'w',
      rounds: [
        {
          action: { type: 'got-it' },
          after: 'a',
          reply: { at: NOW, by: 'device:phone', answer: { effect: 'choose', choice: SPLIT_YES, version: 1 } },
        },
      ],
      links: { tasks, artifacts: [] },
    },
    ...over,
  }) as never;

const make = (id: string, over: Partial<Task> = {}, work: Parameters<typeof workTask>[0] = {}): Task =>
  workTask({ stage: 'spec', ...work }, { id, ...over });

interface Rig {
  readonly service: TopicsService;
  readonly store: MemoryBoardStore;
  readonly changed: BoardChangedEvent[];
  readonly warnings: string[];
  readonly asks: {
    topics: Map<string, TopicRead>;
    agendas: Map<string, AgendaRead>;
    open: OpenAgenda[];
    available: boolean;
  };
}

const rig = (tasks: Task[], options: { failAnnounce?: boolean } = {}): Rig => {
  const store = new MemoryBoardStore(tasks);
  const state = {
    topics: new Map([
      ['A1', topic('A1', 'Big topic')],
      ['A2', topic('A2', 'Small topic')],
    ]),
    agendas: new Map<string, AgendaRead>(),
    open: [] as OpenAgenda[],
    available: true,
  };
  const asks: TopicsAsks = {
    topic: async id => state.topics.get(id),
    agenda: async id => state.agendas.get(id),
    openAgendas: async () => state.open,
    joinedAll: async id => [id],
    get available() {
      return state.available;
    },
  };
  const changed: BoardChangedEvent[] = [];
  const warnings: string[] = [];
  const service = new TopicsService({
    asks,
    rows: {
      idsOn: async (ids, limit) =>
        [...store.cards.values()]
          .filter(
            task =>
              ids.includes(topicAskOf(task) as string) ||
              (task.parent !== null && ids.includes(topicAskOf(store.cards.get(task.parent.id) as Task) as string)),
          )
          .map(task => task.id)
          .slice(0, limit + 1),
    },
    store,
    names: NAMES,
    changed: event => {
      if (options.failAnnounce === true) throw new Error('down');
      changed.push(event);
    },
    clock: { now: () => NOW },
    machineId: () => 'machine-1',
    diagnostics: { warn: message => void warnings.push(message) },
  });
  return { service, store, changed, warnings, asks: state };
};

const SPLIT = splitAgendaTitle('Big topic', 'Small topic');
const refusal = async (work: Promise<unknown>): Promise<string> =>
  await work.then(
    () => 'no refusal',
    (error: Error & { code?: string }) => `${error.code ?? ''}: ${error.message}`,
  );

describe('a topic read from its tasks', () => {
  test('draws the tree, lanes, counts and the to-do list, with the dependencies it waits on', async () => {
    const { service } = rig([
      make('F1', {}, { topic: A1 }),
      make('F2', { parent: { id: 'F1' } }),
      make(
        'F3',
        {
          dependsOn: [
            { task: { id: 'F8' }, until: 'shipped' },
            { task: { id: 'F404' }, until: 'shipped' },
          ],
        },
        { topic: A1 },
      ),
      make('F8', {}, { stage: 'work' }),
    ]);
    const tree = await service.tree('A1');
    expect(tree.topic).toEqual({ id: 'A1', title: 'Big topic', state: 'open', lead: 'lead' });
    expect(tree.top).toEqual(['F1', 'F3']);
    expect(tree.todo.map(item => item.id)).toEqual(['F1', 'F2', 'F3']);
    expect(tree.tasks.find(task => task.id === 'F3')!.waits).toEqual([
      { kind: 'build-after', on: 'F8' },
      { kind: 'build-after', on: 'F404' },
    ]);
    expect(tree.truncated).toBe(false);
  });

  test('an unknown topic, and a topic with no lead, and a daemon with no topics', async () => {
    const world = rig([]);
    expect(await refusal(world.service.tree('A99'))).toBe('not-found: there is no topic ^A99 on this machine');
    world.asks.topics.set('A3', topic('A3', 'Ownerless', { lead: undefined, state: 'archived' }));
    expect((await world.service.tree('A3')).topic).toEqual({ id: 'A3', title: 'Ownerless', state: 'archived' });
    world.asks.available = false;
    expect(await refusal(world.service.tree('A1'))).toContain('invalid: this daemon’s Asks has no topics');
    expect(await refusal(world.service.decisions())).toContain('has no topics');
  });

  test('says when more tasks hang on the topic than are listed', async () => {
    const many = Array.from({ length: 401 }, (_, i) => make(`F${i + 1}`, {}, { topic: A1 }));
    const tree = await rig(many).service.tree('A1');
    expect(tree.truncated).toBe(true);
    expect(tree.tasks).toHaveLength(400);
  });
});

describe('the owner’s decisions', () => {
  test('are ranked over the whole open board, joined to their agendas', async () => {
    const decision: NonCardBlock = {
      kind: 'decision',
      on: null,
      freedBy: 'owner-decision',
      since: NOW,
      note: 'which?',
    };
    const world = rig([
      make('F1', { worldBlocks: [decision] }, { topic: A1 }),
      make('F2', {
        dependsOn: [
          { task: { id: 'F1' }, until: 'done' },
          { task: { id: 'F404' }, until: 'done' },
        ],
      }),
    ]);
    world.asks.open = [{ id: 'A5', title: 'Pick', topic: 'A1', urgency: 1, at: NOW, tasks: ['F1'] }];
    const all = await world.service.decisions();
    expect(all.decisions).toHaveLength(1);
    expect(all.decisions[0]).toMatchObject({ key: 'ask:A5', blocked: ['F1'], frees: ['F1', 'F2'], weight: 4 });
    expect('topic' in all).toBe(false);
    expect((await world.service.decisions('A1')).decisions).toHaveLength(1);
    expect((await world.service.decisions('A2')).decisions).toEqual([]);
    expect((await world.service.decisions('A2')).topic).toBe('A2');
    expect(await refusal(world.service.decisions('A99'))).toContain('not-found');
  });
});

describe('a split moves top tasks', () => {
  const tasks = (): Task[] => [
    make('F1', {}, { topic: A1 }),
    make('F2', {}, { topic: A1 }),
    make('F3', { parent: { id: 'F1' } }),
    make('F4', {}, { topic: A1 }),
  ];

  test('with the owner’s yes, the lead moves the named tasks; the children follow because they read their top task’s topic', async () => {
    const world = rig(tasks());
    world.asks.agendas.set('A5', yes(SPLIT, ['F1', 'F2']));
    const done = await world.service.move('A1', { to: 'A2', tasks: ['F1', 'F2'], agenda: 'A5' }, lead);
    expect(done).toEqual({ from: 'A1', to: 'A2', moved: ['F1', 'F2'], already: [] });
    expect(topicAskOf(world.store.cards.get('F1')!)).toBe('A2');
    expect(world.store.cards.get('F1')!.work!.topic).toEqual({ ferret: 'lead', id: 'A2' });
    expect(topicAskOf(world.store.cards.get('F4')!)).toBe('A1');
    expect(world.store.cards.get('F1')!.history.at(-1)).toMatchObject({
      type: 'note',
      text: 'moved from ^A1 to ^A2 (a split)',
      actor: { kind: 'ferret', ferret: 'lead' },
    });
    // The Board's own line beside it says from when on the owner's words on that topic are about the task.
    expect(world.store.cards.get('F1')!.history.at(-2)).toMatchObject({
      type: 'note',
      text: 'put on the topic #T2 by a move',
      actor: { kind: 'daemon' },
    });
    expect(world.changed).toEqual([{ projectId: PROJECT, taskIds: ['F1', 'F2'] }]);
    expect((await world.service.tree('A2')).tasks.map(task => task.id)).toEqual(['F1', 'F2', 'F3']);
  });

  test('a move without that agenda’s yes is refused for the lead, and nothing moves', async () => {
    const world = rig(tasks());
    expect(await refusal(world.service.move('A1', { to: 'A2', tasks: ['F1'] }, lead))).toContain(
      'forbidden: moving tasks needs the owner’s yes',
    );
    world.asks.agendas.set('A5', yes(SPLIT, ['F1'], 'A1', { closedAs: 'dismissed' }));
    expect(await refusal(world.service.move('A1', { to: 'A2', tasks: ['F1'], agenda: 'A5' }, lead))).toContain(
      'has not said yes',
    );
    expect(await refusal(world.service.move('A1', { to: 'A2', tasks: ['F1'], agenda: 'A6' }, lead))).toContain(
      'moving tasks needs the owner’s yes',
    );
    expect(topicAskOf(world.store.cards.get('F1')!)).toBe('A1');
    expect(world.changed).toEqual([]);
  });

  test('the owner moves with no agenda, and the topic the tasks go to keeps its own lead (or the old one)', async () => {
    const world = rig(tasks());
    world.asks.topics.set('A2', topic('A2', 'Small topic', { lead: undefined }));
    const done = await world.service.move('A1', { to: 'A2', tasks: ['F4'] }, owner);
    expect(done.moved).toEqual(['F4']);
    expect(world.store.cards.get('F4')!.work!.topic).toEqual({ ferret: 'lead', id: 'A2' });
    expect(world.store.cards.get('F4')!.history.at(-1)).toMatchObject({ actor: { kind: 'owner' } });
  });

  test('a retry after a crash moves the rest and nothing twice', async () => {
    const world = rig(tasks());
    world.asks.agendas.set('A5', yes(SPLIT, ['F1', 'F2']));
    await world.service.move('A1', { to: 'A2', tasks: ['F1'], agenda: 'A5' }, owner);
    const again = await world.service.move('A1', { to: 'A2', tasks: ['F1', 'F2'], agenda: 'A5' }, lead);
    expect(again).toEqual({ from: 'A1', to: 'A2', moved: ['F2'], already: ['F1'] });
    const repeat = await world.service.move('A1', { to: 'A2', tasks: ['F1', 'F2'], agenda: 'A5' }, lead);
    expect(repeat).toMatchObject({ moved: [], already: ['F1', 'F2'] });
    expect(world.changed).toHaveLength(2);
  });

  test('dependencies across topics stay: they link tasks, and a move rewrites only the topic', async () => {
    const world = rig([
      make('F1', { dependsOn: [{ task: { id: 'F4' }, until: 'shipped' }] }, { topic: A1 }),
      make('F4', {}, { topic: A1 }),
    ]);
    await world.service.move('A1', { to: 'A2', tasks: ['F1'] }, owner);
    expect(world.store.cards.get('F1')!.dependsOn).toEqual([{ task: { id: 'F4' }, until: 'shipped' }]);
    expect((await world.service.tree('A2')).tasks[0]!.waits).toEqual([{ kind: 'build-after', on: 'F4' }]);
  });

  test('refuses what the rules refuse, an unknown task, a task another move took', async () => {
    const world = rig([...tasks(), make('F5', {}, {})]);
    expect(await refusal(world.service.move('A1', { to: 'A1', tasks: ['F1'] }, owner))).toContain('ANOTHER topic');
    expect(await refusal(world.service.move('A1', { to: 'A2', tasks: ['F404'] }, owner))).toBe(
      'not-found: there is no task &F404 on this machine',
    );
    expect(await refusal(world.service.move('A99', { to: 'A2', tasks: ['F1'] }, owner))).toContain('not-found');
    expect(await refusal(world.service.move('A1', { to: 'A99', tasks: ['F1'] }, owner))).toContain('not-found');
    expect(await refusal(world.service.move('A1', { to: 'A2', tasks: ['F5'] }, owner))).toContain('is not on ^A1');
    // Another move took F1 between the check and the write.
    const racing = rig(tasks());
    const original = racing.store.write.bind(racing.store);
    racing.store.write = (async (id: string, decide: never, stamp: never) => {
      racing.store.cards.set('F1', {
        ...racing.store.cards.get('F1')!,
        work: { ...racing.store.cards.get('F1')!.work!, topic: { ferret: 'lead', id: 'A9' } },
      });
      return await original(id, decide, stamp);
    }) as never;
    expect(await refusal(racing.service.move('A1', { to: 'A2', tasks: ['F1'] }, owner))).toContain(
      'is not a top task on ^A1 any more',
    );
    // The task is gone when the write reads it.
    const gone = rig(tasks());
    gone.store.write = (async (_id: string, decide: (current: undefined) => Promise<unknown>) =>
      await decide(undefined)) as never;
    expect(await refusal(gone.service.move('A1', { to: 'A2', tasks: ['F1'] }, owner))).toContain('not-found');
  });

  test('a failed announcement never fails a move that landed, and says so', async () => {
    const world = rig(tasks(), { failAnnounce: true });
    const done = await world.service.move('A1', { to: 'A2', tasks: ['F4'] }, owner);
    expect(done.moved).toEqual(['F4']);
    expect(world.warnings).toEqual(['the board could not announce a split of ^A1: Error: down']);
  });
});

describe('the topic a task names', () => {
  test('is the ask id of a TOP task’s topic only', () => {
    expect(topicAskOf(make('F1', {}, { topic: A1 }))).toBe('A1');
    expect(topicAskOf(make('F2', { parent: { id: 'F1' } }, { topic: A1 }))).toBeUndefined();
    expect(topicAskOf(make('F3'))).toBeUndefined();
  });
});
