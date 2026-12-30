import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ItemCreateSchema } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * An item that asks says what it is about to somebody who knows nothing of it (docs/agenda.md), and then, in a paragraph of its own, what they do.
 * A Got it may go without, and so may the question "Commit it".
 */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;
let routes: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const publish = { changed: () => undefined };
  topics = new TopicsService({ store: rig.store(), asks: rig.service(), clock: { now: NOW }, publish, activity: idle });
  routes = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

const LEAD = 'ctx-lead';
const CONTEXT = 'The shed keeps the bikes dry. It got a new roof last week. Only the colour of the door is open.';
let made = 0;
const choice = (over: Record<string, unknown> = {}): Record<string, unknown> => {
  made += 1;
  const { now = `${CONTEXT}\n\nPick one.`, ...rest } = over;
  return {
    ...{
      newTopic: `Shed number ${made}`,
      title: `Door colour ${made}`,
      type: 'choice',
      overview: [{ label: 'You wanted', text: 'A door in a calm colour.' }],
    },
    ...{ now, tabs: 'not-needed', after: 'I paint it.' },
    ...{ options: [{ label: 'Green' }, { label: 'Grey' }], recommended: 'Green', why: 'It fits the garden.' },
    ...rest,
  };
};
const send = async (method: string, path: string, who: object, body: object) =>
  await routes({ method, path, headers: who as never, body: JSON.stringify(body) });
const add = async (item: object, who: object = agentIn(LEAD)) =>
  await send('POST', '/v1/agendas', who, { item, newItem: { reason: 'fixture' } });
const sentence = (response: Awaited<ReturnType<typeof add>>) => (jsonBody(response) as { error: string }).error;
/** The one line of advice that comes back with a made item: nothing the board does by itself blocks the ferret. */
const hintOf = (response: Awaited<ReturnType<typeof add>>) => (jsonBody(response) as { hint?: string }).hint;

describe('an item that asks says first what it is about', () => {
  test('with one paragraph alone it is made all the same, and the one line says what to write', async () => {
    const made = await add(choice({ now: 'Pick one.' }));
    expect(made.status).toBe(200);
    expect(hintOf(made)).toContain('now has one paragraph: say first what this is and how it stands');
  });

  test('its last paragraph is a plain sentence, never a list, a quote or a drawing', async () => {
    for (const end of ['- Green\n- Grey', '> which colour?', '```\ncode\n```']) {
      const made = await add(choice({ now: `${CONTEXT}\n\n${end}` }));
      expect([made.status, hintOf(made)]).toEqual([
        200,
        expect.stringContaining('now ends in a list, a quote or a drawing'),
      ]);
    }
  });

  test('the line "You asked:" is no need in a Got it; at the end of an item that asks it is its wish like any last line, and the item is made', async () => {
    const end = 'You asked: which colour?';
    expect((await add(choice({ now: `${CONTEXT}\n\n${end}` }))).status).toBe(200);
    expect(
      (
        await add(
          choice({ now: `${CONTEXT}\n\nYou asked:\n\n> can it do X?\n\nYes, in an hour.\n\nShall I build it?` }),
        )
      ).status,
    ).toBe(200);
    const none = { options: undefined, recommended: undefined, why: undefined };
    expect((await add(choice({ ...none, type: 'got-it', now: `${CONTEXT}\n\n${end}` }))).status).toBe(200);
    expect((await add(choice({ now: `${CONTEXT}\n\nYou asked for a colour. Pick one.` }))).status).toBe(200);
  });

  test('a form and a to-do ask as well; a Got it and "Commit it" may go without', async () => {
    const none = { options: undefined, recommended: undefined, why: undefined, now: 'One line.' };
    const fields = [{ id: 'colour', type: 'text', label: 'Which colour?' }];
    const form = await add(choice({ ...none, type: 'form', fields }));
    expect([form.status, hintOf(form)]).toEqual([200, expect.stringContaining('now has one paragraph')]);
    const steps = [
      { id: 'a', text: 'Buy the paint' },
      { id: 'b', text: 'Wash the door' },
    ];
    const todo = await add(choice({ ...none, type: 'todo', steps }));
    expect([todo.status, hintOf(todo)]).toEqual([200, expect.stringContaining('now has one paragraph')]);
    const gotIt = await add(choice({ ...none, type: 'got-it' }));
    expect([gotIt.status, hintOf(gotIt)]).toEqual([200, undefined]);
    const commit = { options: [{ label: 'Commit it' }, { label: 'Leave it' }], recommended: 'Commit it' };
    expect((await add(choice({ ...commit, now: 'Commit the change now?' }))).status).toBe(200);
  });

  test('its lines and its text stand on the item word for word, for an older build too', async () => {
    const added = await add(choice());
    expect(added.status).toBe(200);
    const { id } = jsonBody(added) as { id: string };
    const read = await topics.readAgenda(id as never, { existing: false });
    expect(read?.page?.overview).toEqual([{ label: 'You wanted', text: 'A door in a calm colour.' }]);
    expect(read?.agenda.whereWeAre).toBe(`${CONTEXT}\n\nPick one.`);
    expect(read?.agenda.premise).toBe('A door in a calm colour.');
  });

  test('the parts an item had before are refused in one sentence that says where their words go', async () => {
    const refused = await add({ ...choice(), about: 'A door.', where: 'It is bare.', need: 'Pick one.' });
    expect(refused.status).toBe(400);
    expect(sentence(refused)).toContain('about, where, need are gone: an item has `overview` and `now` instead');
    expect(sentence(refused)).toContain('fy agenda guide');
  });

  test('a new item that names no task goes back once while a plan of this ferret waits on no item; both reasons in one answer', async () => {
    const WHO = agentIn('ctx-planner');
    await topics.raiseAgenda(
      'board',
      {
        agenda: {
          ...{
            title: 'Approve the spec: the door',
            premise: 'A new door.',
            context: '',
            whereWeAre: 'Nothing is built.',
          },
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: 'approve', label: 'Approve' },
                  { id: 'change', label: 'Change it' },
                ],
                recommended: 'approve',
                why: 'It fits.',
              },
              after: 'Work starts.',
            },
          ],
          links: { tasks: ['F12'], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: crypto.randomUUID(), raiseKey: 'board.spec:F12:v1' },
      'ctx-planner',
    );
    // The ferret is told, once per write and in one line: the plan that waits beside it comes first, being the owner's question twice.
    const lone = choice({ now: 'As discussed.\n\nPick one.' });
    const back = await add(lone, WHO);
    expect([back.status, hintOf(back)]).toEqual([200, expect.stringContaining('links: {tasks: [F12]}')]);
    expect(hintOf(back)).toContain('The item is made as it is');
    // An urgent one is never held, whatever waits beside it.
    expect((await add(choice({ urgency: 2 }), WHO)).status).toBe(200);
    // One that names a task says itself what it is about; another ferret has no plan that waits.
    expect((await add(choice({ links: { tasks: ['F9'] } }), WHO)).status).toBe(200);
    expect((await add(choice())).status).toBe(200);
    // On an item it waits alone no more, so nothing goes back.
    const named = await add(choice({ links: { tasks: ['F12'] } }), WHO);
    expect([named.status, hintOf(named)]).toEqual([200, undefined]);
    expect((await add(choice(), WHO)).status).toBe(200);
  });

  test('a poor context is made, and the one line says what is missing; an urgent one is never told', async () => {
    const thin = 'P95 on r3 still over the gate, B did not help.';
    const poor = choice({ now: `${thin}\n\nPick one.`, newTopic: 'Poor context shed' });
    const back = await add(poor);
    expect(back.status).toBe(200);
    expect(hintOf(back)).toStartWith('now is too thin for somebody who knows nothing of it');
    const urgent = choice({ now: `${thin}\n\nPick one.`, urgency: 2, newTopic: 'Urgent shed' });
    const told = await add(urgent);
    expect([told.status, hintOf(told)]).toEqual([200, undefined]);
    const owner = choice({ now: `${thin}\n\nPick one.`, newTopic: 'Owner shed' });
    expect((await add(owner, human)).status).toBe(200);
  });

  test('a first tab of too many words is made, new or anew, and the one line says so; what was stored before reads and stays', async () => {
    const long = `${CONTEXT} ${'The door has a lock and a handle. '.repeat(10)}`.trim();
    const item = choice({ now: `${long}\n\nPick one.`, newTopic: 'Long shed' });
    const made = await add(item);
    expect(made.status).toBe(200);
    expect(hintOf(made)).toMatch(/^now has \d+ words and holds about 80/u);
    // As an item stored before the limit: written by a part of the daemon.
    const before = { ...item, newTopic: 'Long shed before' };
    const old = await topics.createItem(
      'asks',
      ItemCreateSchema.parse({ item: before, newItem: { reason: 'fixture' } }),
      {
        requestId: 'long-before',
        by: LEAD,
      },
    );
    const read = await topics.readAgenda(old.id as never, { existing: false });
    expect(read?.agenda.whereWeAre).toBe(`${long}\n\nPick one.`);
    const { newTopic: _made, ...rest } = item;
    const put = async (next: object, stillTrue: readonly string[]) =>
      await send('PUT', `/v1/agendas/${old.id}`, agentIn(LEAD), {
        ...{ etag: read?.etag, item: { ...rest, topic: old.topic, ...next } },
        stillTrue: ['overview', 'options', 'recommendation', ...stillTrue],
      });
    expect(hintOf((await put({ title: 'The door' }, ['now'])) as never)).toStartWith('now has ');
    expect(jsonBody(await put({ now: `${CONTEXT}\n\nPick a colour.` }, []))).toMatchObject({ changed: true });
  });
});
