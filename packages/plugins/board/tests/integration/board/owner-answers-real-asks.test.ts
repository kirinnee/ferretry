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

const meta = (by: string) => ({ requestId: crypto.randomUUID(), by });
const topicOf = async (title: string): Promise<string> =>
  (
    await topics.createTopic('f1', { topic: { title, premise: title, tabs: [] } } as never, meta('f1'), undefined, {
      near: false,
    })
  ).id;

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
    'f1',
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
  const view = new Proxy(rig.service().view('board'), {
    get: (target, name) => {
      if (name === 'readAgenda') return (id: never) => topics.readAgenda(id, { existing: false });
      const member = Reflect.get(target, name) as unknown;
      return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
    },
  }) as AsksApiV2;
  expect([...(await new OwnerAnswers(view).to('f1', task))].sort()).toEqual(
    ['Write a plan', 'a short one', 'skip the plan'].sort(),
  );
  // On the other topic the same press is his word for the work there.
  const garden = { ...task, work: { ...task.work, topic: { ferret: 'f1', id: other } } } as Task;
  expect(await new OwnerAnswers(view).to('f1', garden)).toEqual(['Build it without a plan']);
});
