/**
 * The owner's words on his agenda through the REAL Asks (a real `asks.sqlite`, the real `TopicsService`): what is stored when he presses
 * an option, types beside it or fills a form, and that a press for one thing never opens another.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import type { Task } from '../../../contract/index.ts';
import { OwnerAnswers } from '../../../daemon/adapters/owner-answers.ts';
import { hisPressFor } from '../../../daemon/lib/work/his-press.ts';
import { workTask } from '../../support/work.ts';

const NOW = '2026-12-19T17:00:00.000Z';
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

/** As the daemon raises a ferret's item: it calls as itself (`asks`) and names the ferret as the writer. */
const meta = (by: string) => ({ requestId: crypto.randomUUID(), by });
const topicOf = async (title: string): Promise<string> =>
  (
    await topics.createTopic('asks', { topic: { title, premise: title, tabs: [] } } as never, meta('f1'), undefined, {
      near: false,
    })
  ).id;

/** The board's view of Asks, with the read of an agenda the daemon adds to it. */
const boardView = (): AsksApiV2 =>
  new Proxy(rig.service().view('board'), {
    get: (target, name) => {
      if (name === 'readAgenda') return (id: never) => topics.readAgenda(id, { existing: false });
      const member = Reflect.get(target, name) as unknown;
      return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
    },
  }) as AsksApiV2;

const CHOICE = {
  type: 'choice',
  options: [
    { id: 'just-do-it', label: 'Write a plan' },
    { id: 'b', label: 'Build it without a plan' },
  ],
  recommended: 'b',
  why: 'it is small',
};
const FORM = { type: 'form', fields: [{ id: 'how', type: 'text', label: 'No plan, or a plan?' }] };

const answered = async (
  topic: string,
  title: string,
  action: unknown,
  reply: unknown,
  tasks: readonly string[] = [],
) => {
  const made = await topics.createAgenda(
    'asks',
    {
      agenda: {
        title,
        topic,
        premise: 'Just do it, no plan?',
        context: '',
        whereWeAre: 'It waits.',
        rounds: [{ action, after: 'I begin.' }],
        links: { tasks, artifacts: [] },
      },
      urgency: 1,
    } as never,
    meta('f1'),
    undefined,
    undefined,
    { near: false },
  );
  const read = await topics.readAgenda(made.id, { existing: false });
  await topics.answerAgenda('asks', made.id, { etag: read?.etag, reply } as never, meta('host'));
};

test('pressed, typed and filled in: his words, and nothing of the ferret’s title, premise, option ids or other topics', async () => {
  const mine = await topicOf('Badge colour');
  const other = await topicOf('Garden list');
  await answered(mine, 'Without a plan?', CHOICE, { type: 'choice', choice: 'just-do-it', text: 'a short one' });
  await answered(mine, 'How to build the badge', FORM, { type: 'form', values: { how: 'skip the plan' } });
  await answered(other, 'Garden without a plan?', CHOICE, { type: 'choice', choice: 'b' });
  await answered(mine, 'Another one', CHOICE, { type: 'choice', choice: 'b' }, ['F99']);

  const task = {
    ...workTask({ stage: 'triage', topic: { ferret: 'f1', id: mine } }),
    createdAt: '2026-01-01T00:00:00.000Z',
  } as unknown as Task;
  const view = boardView();
  expect([...(await new OwnerAnswers(view).to('f1', task))].sort()).toEqual(
    ['Write a plan', 'a short one', 'skip the plan'].sort(),
  );
  // On the other topic the same press is his word for the work there.
  const garden = { ...task, work: { ...task.work, topic: { ferret: 'f1', id: other } } } as Task;
  expect(await new OwnerAnswers(view).to('f1', garden)).toEqual(['Build it without a plan']);
});

test('the first of the ten wishes: an item as a ferret writes it, his press, and the ferret’s rewrite right after it', async () => {
  const wish = {
    newTopic: 'Small questions',
    title: 'Slugify underscore option',
    type: 'choice',
    about: 'You asked: can slugify let me choose underscores?',
    where: 'Not yet: it always writes dashes.',
    need: 'not-needed',
    tabs: 'not-needed',
    options: [
      { label: 'Build it', detail: 'An option for underscores, dash stays the default. Also a flag on the command.' },
      { label: 'No', detail: 'Leave slugify as it is.' },
    ],
    recommended: 'Build it',
    why: 'Small, and nobody else changes.',
    after: 'Build it: I add it. No: nothing changes.',
  };
  const made = await topics.createItem('asks', { item: wish } as never, meta('w1'), { near: false });
  const task = { ...workTask({ stage: 'spec' }, { owner: 'w1' }), createdAt: '2026-01-01T00:00:00.000Z' } as Task;
  const reader = new OwnerAnswers(boardView());
  expect(await reader.presses('w1', task)).toEqual([]);

  const read = await topics.readAgenda(made.id, { existing: false });
  await topics.answerAgenda(
    'asks',
    made.id,
    { etag: read?.etag, reply: { type: 'choice', choice: 'build-it' } } as never,
    meta('host'),
  );
  const [press] = await reader.presses('w1', task);
  expect(press).toMatchObject({ item: made.id, topic: made.topic, names: [], words: 'Build it', unchanged: true });
  expect(press?.shown).toContain('dash stays the default');

  // It writes over the item at once, as the real one did: his press and the text he pressed stay, the rest is no longer what he read.
  const answered = await topics.readAgenda(made.id, { existing: false });
  const { newTopic: _new, options: _options, recommended: _pick, why: _why, ...rest } = wish;
  await topics.replaceItem(
    'asks',
    made.id,
    {
      etag: answered?.etag,
      item: { ...rest, topic: made.topic, type: 'got-it', where: 'Finished. It is built.' },
    } as never,
    meta('w1'),
  );
  const [after] = await reader.presses('w1', task);
  expect(after).toMatchObject({ words: 'Build it', unchanged: false });
  expect(after?.shown).toContain('dash stays the default');
  expect(hisPressFor(task, [after as never], [task], 'w1')?.item).toBe(made.id);
  expect(await reader.presses('w2', task)).toEqual([]);
});

test('typed instead of pressed: the text of the one option that says build', async () => {
  const at = '2026-12-19T17:00:00.000Z';
  const options = [
    { id: 'build-it', label: 'Build it', detail: 'An option for underscores. Dash stays the default.' },
    { id: 'no', label: 'No' },
  ];
  const reply = { at, by: 'host', answer: { effect: 'reply', text: 'yes, build it', version: 1 } };
  const asks = {
    find: async () => ({ rows: [{ id: 'A2', raiser: 'w1', at }], next: null }),
    child: async () => ({ rows: [], next: null }),
    readAgenda: async () => ({
      etag: 'A2.v2',
      topic: 'A1',
      agenda: { context: '', rounds: [{ action: { type: 'choice', options }, reply }], links: { tasks: [] } },
    }),
  };
  const task = { ...workTask({ stage: 'spec' }, { owner: 'w1' }), createdAt: '2026-01-01T00:00:00.000Z' } as Task;
  const [press] = await new OwnerAnswers(asks as never).presses('w1', task);
  expect(press).toMatchObject({ words: 'yes, build it', option: 'An option for underscores. Dash stays the default.' });
});
