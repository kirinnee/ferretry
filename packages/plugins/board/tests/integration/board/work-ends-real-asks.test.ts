/**
 * A BUILT TASK AND THE OWNER'S AGENDA, over the real Asks (a real `asks.sqlite`, the real topics): an item about the task that still wants an answer keeps it out
 * of Done, a plain notice does not, and the move closes and answers nothing.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { type AsksApiV2, markOf } from '@ferretry/core-asks/contract/v2';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { type Task, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { askedAbout } from '../../../daemon/job-result-wiring.ts';
import { WorkEnds } from '../../../daemon/lib/work/work-ends.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const NOW = '2026-12-19T17:00:00.000Z';
const TRY_IT = {
  type: 'choice',
  options: [
    { id: 'works', label: 'It works' },
    { id: 'no', label: 'It does not' },
  ],
  recommended: 'works',
  why: 'it passed its checks',
};

let rig: AsksRig;
let topics: TopicsService;
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => {} },
    activity: () => 'unavailable',
  });
});
afterAll(async () => await rig.dispose());

const meta = (by: string) => ({ requestId: crypto.randomUUID(), by });
const near = { near: false };

/** An item of the ferret's about `task`, as the daemon raises it. */
const raise = async (task: string, action: unknown): Promise<string> => {
  const title = `About ${task}`;
  const topic = await topics.createTopic(
    'asks',
    { topic: { title, premise: title, tabs: [] } } as never,
    meta('f1'),
    undefined,
    near,
  );
  const agenda = {
    title: 'Try the garden list',
    topic: topic.id,
    premise: 'It is built.',
    context: '',
    whereWeAre: 'It waits.',
    rounds: [{ action, after: 'I go on.' }],
    links: { tasks: [task], artifacts: [] },
  };
  return (await topics.createAgenda('asks', { agenda, urgency: 1 } as never, meta('f1'), undefined, undefined, near))
    .id;
};
const stateOf = async (item: string) => (await rig.service().show(item as never))?.state;

const world = (id: string) => {
  const view = new Proxy(rig.service().view('board'), {
    get: (target, name) => {
      if (name === 'readAgenda') return (item: never) => topics.readAgenda(item, { existing: false });
      // As Asks hands it to a plugin: each open question with the task it names, and none for a thing that only tells.
      if (name === 'openTaskLinks')
        return async (after: never, limit: number) => {
          const page = await rig.service().openTaskLinks(after, limit);
          const links = page.rows.flatMap(({ id, from, task, waiting, told }) => {
            const mark = markOf({ waiting, raisedByHelper: false, told });
            return mark === null ? [] : [{ ask: `A${String(id)}`, from: from ?? undefined, task, mark }];
          });
          return { links, next: page.next };
        };
      const member = Reflect.get(target, name) as unknown;
      return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
    },
  }) as AsksApiV2;
  const base = workTask(
    {
      kind: 'make',
      stage: 'built',
      triage: triage(),
      milestones: { builtAt: NOW },
      spec: workSpecOf({ version: 1, markdown: '## Goal\n\nA list.' }),
    },
    { id },
  );
  const pr = {
    url: 'https://github.com/o/r/pull/1',
    number: 1,
    repo: 'o/r',
    state: 'merged',
    draft: false,
    checks: 'passing',
  };
  const merged = {
    mergedAt: NOW,
    mergeSha: 'a'.repeat(40),
    releasedIn: null,
    polledAt: NOW,
    baseRefName: 'main',
    intoDefault: true,
  };
  const staged = {
    seq: 90,
    at: NOW,
    actor: { kind: 'daemon' },
    type: 'staged',
    from: 'work',
    to: 'built',
    reason: null,
    lane: 'built',
  };
  const state = {
    task: {
      ...base,
      links: { ...base.links, prs: [{ ...pr, ...merged }] },
      history: [...base.history, staged],
    } as unknown as Task,
  };
  const warned: string[] = [];
  const ends = new WorkEnds({
    now: () => NOW,
    tasks: async () => [state.task],
    get: async () => state.task,
    standing: async () => ({ kind: 'no-loop' }),
    waiting: async () => [],
    asked: askedAbout(view),
    write: async (_id: TaskId, next) => {
      state.task = next(state.task) ?? state.task;
    },
    warn: message => void warned.push(message),
  });
  return { ends, warned, stage: () => state.task.work.stage };
};

test('an item that wants an answer keeps the task at Built; the look answers and closes nothing; his answer lets it go on', async () => {
  const w = world('F701');
  const item = await raise('F701', TRY_IT);
  await w.ends.tick();
  await w.ends.tick();
  expect(w.stage()).toBe('built');
  expect(await stateOf(item)).toBe('open');

  const read = await topics.readAgenda(item as never, { existing: false });
  await topics.answerAgenda(
    'asks',
    item as never,
    { etag: read?.etag, reply: { type: 'choice', choice: 'works' } } as never,
    meta('host'),
  );
  await w.ends.tick();
  expect(w.stage()).toBe('done');
  expect(w.warned).toEqual([]);
});

test('an item he put on Later still waits for him, so it holds the task too', async () => {
  const w = world('F704');
  const item = await raise('F704', TRY_IT);
  const read = await topics.readAgenda(item as never, { existing: false });
  await topics.answerAgenda(
    'asks',
    item as never,
    { etag: read?.etag, reply: { type: 'later' } } as never,
    meta('host'),
  );
  await w.ends.tick();
  expect(w.stage()).toBe('built');
  expect(w.warned).toEqual([]);
});

test('a notice that asks nothing holds nothing, and stays open for him to read; nor does an item about another task', async () => {
  const w = world('F702');
  const notice = await raise('F702', { type: 'got-it' });
  const other = await raise('F703', TRY_IT);
  await w.ends.tick();
  expect(w.stage()).toBe('done');
  expect([await stateOf(notice), await stateOf(other)]).toEqual(['open', 'open']);
  expect(w.warned).toEqual([]);
});

/** An item of the ferret's that only shows the spec of `task` and asks nothing itself. */
const shows = async (task: string): Promise<string> =>
  (
    await topics.createItem(
      'asks',
      {
        item: {
          title: `The work of ${task}`,
          type: 'got-it',
          overview: [{ label: 'You wanted', text: 'A list of the garden' }],
          now: 'The spec is written.\n\nRead it.',
          after: 'Then I go on.',
          tabs: [{ id: 'spec', 'from-work': 'spec', task }],
        },
      } as never,
      meta('f1'),
      { near: false, topicsOff: true },
    )
  ).id;

// The second way proves the item's own tab: there the yes names no task, so nothing else can hold it.
for (const [task, tasks, way] of [
  ['F705', ['F705'], 'the yes names the task'],
  ['F707', [], 'only the tab of the item does'],
] as const)
  test(`a yes that stands ON an item holds its task, though the item itself asks nothing; given there, the task goes on (${way})`, async () => {
    const w = world(task);
    const item = await shows(task);
    const yes = await topics.raiseAgenda(
      'board',
      {
        agenda: {
          title: 'Approve the spec: The garden list',
          premise: 'A list.',
          context: '',
          whereWeAre: 'It waits.',
          rounds: [{ action: TRY_IT, after: 'Work starts.' }],
          links: { tasks, artifacts: [] },
        },
        urgency: 1,
      } as never,
      { requestId: crypto.randomUUID(), raiseKey: `board.spec:${task}:v1` },
      'f1',
    );
    const onItem = async () => (await topics.readAgenda(item as never, { existing: false }))?.hung;
    expect((await onItem())?.map(act => [act.id as string, act.state])).toEqual([[yes as string, 'open']]);
    await w.ends.tick();
    expect(w.stage()).toBe('built');

    const read = await topics.readAgenda(yes, { existing: false });
    await topics.answerAgenda(
      'asks',
      yes,
      { etag: read?.etag, reply: { type: 'choice', choice: 'works' } } as never,
      meta('host'),
    );
    await w.ends.tick();
    expect(w.stage()).toBe('done');
    expect(await stateOf(item)).toBe('open');
    expect(w.warned).toEqual([]);
  });

test('the same item with no yes on it holds nothing', async () => {
  const w = world('F706');
  await shows('F706');
  await w.ends.tick();
  expect(w.stage()).toBe('done');
});
