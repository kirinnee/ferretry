import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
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
/** What a write says under what it did. */
const hintOf = (response: Awaited<ReturnType<typeof add>>): string =>
  String((jsonBody(response) as { hint?: string }).hint ?? '');

describe('an item that asks says first what it is about', () => {
  test('with one paragraph alone it is written, and the line says what would read better', async () => {
    const made = await add(choice({ now: 'Pick one.' }));
    expect([made.status, hintOf(made)]).toEqual([
      200,
      expect.stringContaining('now has one paragraph: it reads better'),
    ]);
    const { id } = jsonBody(made) as { id: string };
    expect((await topics.readAgenda(id as never, { existing: false }))?.agenda.whereWeAre).toBe('Pick one.');
  });

  test('its last paragraph is best a plain sentence: a list, a quote or a drawing there is told', async () => {
    for (const end of ['- Green\n- Grey', '> which colour?', '```\ncode\n```'])
      expect(hintOf(await add(choice({ now: `${CONTEXT}\n\n${end}` })))).toContain(
        'now ends in a list, a quote or a drawing',
      );
    expect(hintOf(await add(choice()))).toBe('');
  });

  test('a choice with no pick is written, and told once a pick is missing', async () => {
    const made = await add(choice({ recommended: undefined, why: undefined }));
    expect([made.status, hintOf(made)]).toEqual([200, expect.stringContaining('the option you would take and why')]);
    const { id } = jsonBody(made) as { id: string };
    expect((await topics.readAgenda(id as never, { existing: false }))?.action).toMatchObject({
      type: 'choice',
      options: [{ label: 'Green' }, { label: 'Grey' }],
    });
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
    const steps = [
      { id: 'a', text: 'Buy the paint' },
      { id: 'b', text: 'Wash the door' },
    ];
    const commit = { options: [{ label: 'Commit it' }, { label: 'Leave it' }], recommended: 'Commit it' };
    for (const [item, told] of [
      [choice({ ...none, type: 'form', fields }), true],
      [choice({ ...none, type: 'todo', steps }), true],
      [choice({ ...none, type: 'got-it' }), false],
      [choice({ ...commit, now: 'Commit the change now?' }), false],
    ] as const) {
      const made = await add(item);
      expect([item.type, made.status, hintOf(made) !== '']).toEqual([item.type, 200, told]);
    }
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

  test('the parts an item had before stand in its text, every word of them, and one sentence says so', async () => {
    const made = await add({ ...choice(), about: 'A door.', where: 'It is bare.', need: 'Take your time.' });
    expect(made.status).toBe(200);
    expect(hintOf(made)).toContain('about, where, need: these words stand in `now`');
    const { id } = jsonBody(made) as { id: string };
    expect((await topics.readAgenda(id as never, { existing: false }))?.agenda.whereWeAre).toBe(
      `${CONTEXT}\n\nA door.\n\nIt is bare.\n\nTake your time.\n\nPick one.`,
    );
  });

  test('a new item that names no task is written and told of a plan of this ferret that waits on no item', async () => {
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
    const says = async (over: Record<string, unknown>, who: object = WHO) => {
      const made = await add(choice(over), who);
      expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
      return hintOf(made);
    };
    const line = 'links: {tasks: [F12]}';
    // One line at a time: a thin text first, the plan when nothing else is to say.
    expect(await says({ now: 'As discussed.\n\nPick one.' })).toContain('now is too thin');
    expect(await says({})).toContain(line);
    // One that names a task says itself what it is about; another ferret has no plan that waits.
    expect(await says({ links: { tasks: ['F9'] } })).not.toContain(line);
    expect(await says({}, agentIn(LEAD))).not.toContain(line);
    // On an item it waits alone no more, so nothing is said.
    expect(await says({ links: { tasks: ['F12'] } })).not.toContain(line);
    expect(await says({})).not.toContain(line);
  });

  test('a poor context is written, and one line says what is missing; nothing of an urgent one, nor to the owner', async () => {
    const thin = 'P95 on r3 still over the gate, B did not help.';
    const poor = await add(choice({ now: `${thin}\n\nPick one.` }));
    expect([poor.status, hintOf(poor)]).toEqual([
      200,
      expect.stringMatching(/^now is too thin for somebody who knows nothing of it/u),
    ]);
    const urgent = await add(choice({ now: `${thin}\n\nPick one.`, urgency: 2 }));
    expect([urgent.status, hintOf(urgent)]).toEqual([200, '']);
    const owner = await add(choice({ now: `${thin}\n\nPick one.` }), human);
    expect([owner.status, hintOf(owner)]).toEqual([200, '']);
  });

  test('a first tab of too many words is written whole, new or anew, and told with its count', async () => {
    const long = `${CONTEXT} ${'The door has a lock and a handle. '.repeat(10)}`.trim();
    const { newTopic, ...rest } = choice({ now: `${long}\n\nPick one.` });
    const made = await add({ ...rest, newTopic });
    expect([made.status, hintOf(made)]).toEqual([
      200,
      expect.stringMatching(/^now has \d+ words: about 80 are read well/u),
    ]);
    const { id, topic } = jsonBody(made) as { id: string; topic: string };
    const read = async () => await topics.readAgenda(id as never, { existing: false });
    expect((await read())?.agenda.whereWeAre).toBe(`${long}\n\nPick one.`);
    const put = async (next: object) =>
      await send('PUT', `/v1/agendas/${id}`, agentIn(LEAD), {
        ...{ etag: (await read())?.etag, item: { ...rest, topic, ...next } },
        stillTrue: ['overview', 'options', 'recommendation', 'now'],
      });
    const again = await put({ title: 'The door' });
    expect([jsonBody(again), hintOf(again)]).toMatchObject([
      { changed: true },
      expect.stringMatching(/^now has \d+ words/u),
    ]);
    const short = await put({ title: 'The door', now: `${CONTEXT}\n\nPick a colour.` });
    expect([jsonBody(short), hintOf(short)]).toMatchObject([{ changed: true }, '']);
  });
});
