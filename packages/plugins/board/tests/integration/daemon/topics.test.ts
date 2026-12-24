/**
 * Board's topic routes over the real daemon half (Work wiring E7b): the real sqlite store (the topic index and the tree walk), the real
 * routes, the board's own admission, and Asks' two objects read through the view's `readTopic` / `readAgenda` / `find` (the stub keeps no
 * topics, so they are stood in here with the shapes `TopicsService` reads).
 */
import { describe, expect, test } from 'bun:test';
import type { AgendaRead, AsksApiV2, AskRow, TopicRead } from '@ferretry/core-asks/contract/v2';
import { SPLIT_YES, type NonCardBlock, type Task, type TaskId, splitAgendaTitle } from '../../../contract/index.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { as, boot } from './harness.ts';

const A1 = { ferret: 'lead', id: 'A1' };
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
const agendaRead = (id: string, title: string, tasks: string[], reply?: unknown): AgendaRead =>
  ({
    id,
    etag: reply === undefined ? `${id}.v1` : `${id}.v2`,
    state: reply === undefined ? 'open' : 'answered',
    waiting: 'owner',
    topic: 'A1',
    ...(reply === undefined ? {} : { closedAs: 'answered' }),
    action: { type: 'got-it' },
    agenda: {
      title,
      topic: 'A1',
      premise: 'p',
      context: '',
      whereWeAre: 'w',
      rounds: [
        {
          action: { type: 'got-it' },
          after: 'a',
          ...(reply === undefined ? {} : { reply: { at: NOW, ...(reply as object) } }),
        },
      ],
      links: { tasks, artifacts: [] },
    },
  }) as never;
const row = (id: string): AskRow =>
  ({
    id,
    ref: `^${id}`,
    type: 'agenda',
    state: 'open',
    title: id,
    urgency: 2,
    waiting: 'owner',
    about: { kind: 'machine' },
    raisedBy: 'agent',
    at: NOW,
  }) as never;

const work = (id: string, over: Partial<Task> = {}, block: Parameters<typeof workTask>[0] = {}): Task =>
  ({ ...workTask({ stage: 'spec', ...block }), id: id as TaskId, ...over }) as never;
const decision: NonCardBlock = {
  kind: 'decision',
  on: null,
  freedBy: 'owner-decision',
  since: NOW,
  note: 'which one?',
};

/** The board over its real store, with Asks' topics stood in by these maps. */
const world = async (options: { topics?: boolean } = {}) => {
  const topics = new Map([
    ['A1', topic('A1', 'Big topic')],
    ['A2', topic('A2', 'Small topic')],
  ]);
  const agendas = new Map<string, AgendaRead>();
  const open: AskRow[] = [];
  const booted = await boot({
    through: view =>
      new Proxy(view, {
        get: (target, key) => {
          if (options.topics !== false && key === 'readTopic') return async (id: string) => topics.get(id);
          if (options.topics !== false && key === 'readAgenda') return async (id: string) => agendas.get(id);
          if (key === 'find')
            return async (query: { type?: string[] }) =>
              query.type?.[0] === 'agenda'
                ? { v: 1, entity: 'ask', rows: open, next: null, version: 1, indexedAt: NOW }
                : await (target as AsksApiV2).find(query as never);
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      }),
  });
  const put = async (task: Task): Promise<void> => {
    await booted.store.write(task.id, async () => ({ task: task as never, result: null }));
  };
  const get = async (path: string, query: Record<string, string> = {}, caller = 'owner') =>
    await booted.host.request('GET', path, { query, headers: as(caller) });
  const post = async (path: string, body: unknown, caller = 'owner') =>
    await booted.host.request('POST', path, { body, headers: as(caller) });
  return { ...booted, topics, agendas, open, put, get, post };
};

describe('GET /v1/board/topics/:ask', () => {
  test('a tiny ask of his that goes to work at once shows on its topic: its own title, stage and lane (where he reads its intent)', async () => {
    const w = await world();
    await w.put(work('F1', { title: 'Rename the footer link', assignee: 'f1' }, { stage: 'triage', topic: A1 }));
    const triaged = await w.post('/v1/board/tasks/F1/triage', {
      triage: {
        kind: 'make',
        size: 'tiny',
        clarity: {
          answers: {
            doneCheckable: true,
            placeKnown: true,
            approachKnown: true,
            inputsReachable: true,
            noBlockingUnknowns: true,
            easyToUndo: true,
          },
          goalUnclear: false,
        },
        assumptions: [],
        discovery: null,
        risk: { level: 'low', tags: [] },
        emergency: false,
      },
    });
    expect(triaged.status === 200 ? 'ok' : triaged.body).toBe('ok');

    const read = await w.get('/v1/board/topics/A1');

    expect(read.status).toBe(200);
    const tree = read.json<{ todo: { id: string; title: string; stage: string; lane: string }[] }>();
    expect(tree.todo).toEqual([
      expect.objectContaining({ id: 'F1', title: 'Rename the footer link', stage: 'work', lane: 'doing' }),
    ]);
  });

  test('draws a topic’s tree from the real store: top tasks, their children, lanes, counts and the live to-do list', async () => {
    const w = await world();
    await w.put(work('F1', { title: 'Parent' }, { topic: A1 }));
    await w.put(work('F2', { parent: { id: 'F1' }, assignee: 'f1' }, { stage: 'work' }));
    await w.put(work('F3', { parent: { id: 'F2' } }, { stage: 'done' }));
    await w.put(work('F4', { title: 'Elsewhere' }, { topic: { ferret: 'lead', id: 'A9' } }));
    await w.put(boardTask({ id: 'F5' }));
    const read = await w.get('/v1/board/topics/A1');
    expect(read.status).toBe(200);
    const tree = read.json<{
      top: string[];
      tasks: { id: string; lane: string; children: string[] }[];
      counts: unknown;
      todo: { id: string }[];
      lanes: unknown;
      truncated: boolean;
    }>();
    expect(tree.top).toEqual(['F1']);
    expect(tree.tasks.map(task => [task.id, task.lane, task.children])).toEqual([
      ['F1', 'spec', ['F2']],
      ['F2', 'doing', ['F3']],
      ['F3', 'done', []],
    ]);
    expect(tree.counts).toEqual({ total: 3, open: 2, closed: 1 });
    expect(tree.todo.map(item => item.id)).toEqual(['F1', 'F2']);
    expect(tree.lanes).toEqual({ spec: 1, doing: 1, done: 1 });
    expect(tree.truncated).toBe(false);
    // a closed task leaves the to-do list in the next read
    await w.put({ ...(await w.store.get('F2' as TaskId))!, work: { kind: 'make', stage: 'done' } } as never);
    expect((await w.get('/v1/board/topics/A1')).json<{ todo: { id: string }[] }>().todo.map(item => item.id)).toEqual([
      'F1',
    ]);
  });

  test('an archived top task takes what hangs under it out of the tree: a child is never read as a top task of its own', async () => {
    const w = await world();
    await w.put(work('F1', {}, { topic: A1 }));
    await w.put(work('F2', { parent: { id: 'F1' } }, { stage: 'work' }));
    await w.put(work('F3', { parent: { id: 'F2' } }, { stage: 'work' }));
    await w.put(work('F4', {}, { topic: A1 }));
    const archived = await w.db.mutate({
      request: { caller: 'test', requestId: 'archive-f1', digest: 'x', result: '{}' },
      statements: [{ sql: 'UPDATE tasks SET archived_at = ? WHERE id = ?', params: [NOW, 'F1'] }],
    });
    expect(archived.ok).toBe(true);
    const tree = (await w.get('/v1/board/topics/A1')).json<{ top: string[]; tasks: { id: string }[] }>();
    expect(tree.top).toEqual(['F4']);
    expect(tree.tasks.map(task => task.id)).toEqual(['F4']);
  });

  test('an unknown topic is 404, a bad id 400, and a daemon whose Asks has no topics says so', async () => {
    const w = await world();
    expect((await w.get('/v1/board/topics/A99')).status).toBe(404);
    expect((await w.get('/v1/board/topics/topic')).status).toBe(400);
    const none = await world({ topics: false });
    const refused = await none.get('/v1/board/topics/A1');
    expect(refused.status).toBe(400);
    expect(refused.body).toContain('has no topics');
  });
});

describe('POST /v1/board/topics/:ask/move', () => {
  test('the owner moves top tasks onto another topic, children follow, a repeat moves nothing twice', async () => {
    const w = await world();
    await w.put(work('F1', {}, { topic: A1 }));
    await w.put(work('F2', { parent: { id: 'F1' } }, { stage: 'work' }));
    await w.put(work('F3', {}, { topic: A1 }));
    const moved = await w.post('/v1/board/topics/A1/move', { to: 'A2', tasks: ['F1'] });
    expect(moved.status).toBe(200);
    expect(moved.json()).toEqual({ from: 'A1', to: 'A2', moved: ['F1'], already: [] });
    expect((await w.get('/v1/board/topics/A2')).json<{ tasks: { id: string }[] }>().tasks.map(task => task.id)).toEqual(
      ['F1', 'F2'],
    );
    expect((await w.get('/v1/board/topics/A1')).json<{ top: string[] }>().top).toEqual(['F3']);
    expect((await w.post('/v1/board/topics/A1/move', { to: 'A2', tasks: ['F1'] })).json()).toEqual({
      from: 'A1',
      to: 'A2',
      moved: [],
      already: ['F1'],
    });
    const stored = (await w.store.get('F1' as TaskId))!;
    expect(stored.work!.topic).toEqual({ ferret: 'lead', id: 'A2' });
    expect(stored.history.at(-1)).toMatchObject({ type: 'note', text: 'moved from ^A1 to ^A2 (a split)' });
  });

  test('a ferret moves only with the owner’s yes in the agenda that asked, and not without it', async () => {
    const w = await world();
    await w.put(work('F1', {}, { topic: A1 }));
    const title = splitAgendaTitle('Big topic', 'Small topic');
    const ask = { to: 'A2', tasks: ['F1'], agenda: 'A5' };
    expect((await w.post('/v1/board/topics/A1/move', { to: 'A2', tasks: ['F1'] }, 'ferret:lead')).status).toBe(403);
    w.agendas.set('A5', agendaRead('A5', title, ['F1']));
    expect((await w.post('/v1/board/topics/A1/move', ask, 'ferret:lead')).status).toBe(403);
    w.agendas.set(
      'A5',
      agendaRead('A5', title, ['F1'], {
        by: 'device:phone',
        answer: { effect: 'choose', choice: 'not-now', version: 1 },
      }),
    );
    expect((await w.post('/v1/board/topics/A1/move', ask, 'ferret:lead')).status).toBe(403);
    w.agendas.set(
      'A5',
      agendaRead('A5', title, ['F1'], {
        by: 'device:phone',
        answer: { effect: 'choose', choice: SPLIT_YES, version: 1 },
      }),
    );
    expect((await w.post('/v1/board/topics/A1/move', ask, 'ferret:other')).status).toBe(403);
    const yes = await w.post('/v1/board/topics/A1/move', ask, 'ferret:lead');
    expect(yes.status).toBe(200);
    expect(yes.json()).toMatchObject({ moved: ['F1'] });
    expect((await w.store.get('F1' as TaskId))!.history.at(-1)).toMatchObject({
      actor: { kind: 'ferret', ferret: 'lead' },
    });
  });

  test('refuses a task that is not on the topic, one that does not exist, and a malformed request', async () => {
    const w = await world();
    await w.put(work('F1', {}, { topic: { ferret: 'lead', id: 'A9' } }));
    expect((await w.post('/v1/board/topics/A1/move', { to: 'A2', tasks: ['F1'] })).status).toBe(400);
    expect((await w.post('/v1/board/topics/A1/move', { to: 'A2', tasks: ['F404'] })).status).toBe(404);
    expect((await w.post('/v1/board/topics/A1/move', { to: 'A2', tasks: [] })).status).toBe(400);
  });
});

describe('GET /v1/board/work/decisions', () => {
  test('ranks the owner’s open decisions by what they free, joined to the agenda that asks each', async () => {
    const w = await world();
    await w.put(work('F1', { worldBlocks: [decision] }, { topic: A1 }));
    await w.put(work('F2', { dependsOn: [{ task: { id: 'F1' }, until: 'done' }] }));
    await w.put(work('F3', { worldBlocks: [decision] }, { topic: { ferret: 'lead', id: 'A2' } }));
    w.open.push(row('A5'), row('A6'));
    // A6 was answered between the list and the read: it is no longer an agenda to join.
    w.agendas.set('A5', agendaRead('A5', 'Pick one', ['F1']));
    const read = await w.get('/v1/board/work/decisions');
    expect(read.status).toBe(200);
    const body = read.json<{
      decisions: { key: string; frees: string[]; weight: number; ask: { id: string } | null }[];
    }>();
    expect(
      body.decisions.map(decision => [decision.key, decision.frees, decision.weight, decision.ask?.id ?? null]),
    ).toEqual([
      ['ask:A5', ['F1', 'F2'], 4, 'A5'],
      ['F3:decision', ['F3'], 2, null],
    ]);
    const onA2 = (await w.get('/v1/board/work/decisions', { topic: 'A2' })).json<{
      topic: string;
      decisions: { key: string }[];
    }>();
    expect(onA2.topic).toBe('A2');
    expect(onA2.decisions.map(each => each.key)).toEqual(['F3:decision']);
    expect((await w.get('/v1/board/work/decisions', { topic: 'A99' })).status).toBe(404);
    expect((await w.get('/v1/board/work/decisions', { topic: 'x' })).status).toBe(400);
  });
});
