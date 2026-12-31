import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  call = routeDispatcher(
    topicRoutes(
      new TopicsService({
        store: rig.store(),
        asks: rig.service(),
        clock: { now: NOW },
        publish: { changed: () => undefined },
        activity: idle,
      }),
    ),
  );
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const GOT_IT = { action: { type: 'got-it' }, after: 'Nothing else.' };
const CHOICE = {
  action: {
    type: 'choice',
    options: [
      { id: 'one', label: 'Small' },
      { id: 'two', label: 'Large' },
    ],
    recommended: 'one',
    why: 'It is cheaper.',
  },
  after: 'It is set.',
};
const agenda = (topic: string, title: string, over: Record<string, unknown> = {}) => ({
  title,
  topic,
  premise: 'Why it matters.',
  context: 'Some context.',
  whereWeAre: 'Where we are.',
  rounds: [GOT_IT],
  links: { tasks: [], artifacts: [] },
  ...over,
});
const topicOf = async (who: object, title: string) =>
  (
    jsonBody(
      await send('POST', '/v1/topics', who, { topic: { title, premise: 'P', tabs: [] }, newItem: { reason: 'x' } }),
    ) as { id: string }
  ).id;

describe('topic agenda new and put carry the same checks as add and put', () => {
  test('a ferret’s agenda that repeats its own open one goes onto it; one that only looks like it, --new and the owner’s are made', async () => {
    const lead = agentIn('f-ag-1');
    const topic = await topicOf(lead, 'Relay work');
    const add = async (who: object, title: string, more: object = {}) => {
      const made = await send('POST', '/v1/agendas', who, {
        agenda: agenda(topic, title, { rounds: [CHOICE] }),
        ...more,
      });
      expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
      return jsonBody(made) as { id: string; existing?: true; hint?: string };
    };
    const first = await add(lead, 'Pick the relay plan');
    const again = await add(lead, 'Pick the relay plan');
    expect(again).toMatchObject({ id: first.id, existing: true, hint: expect.stringContaining(`^${first.id} `) });
    const others = [
      await add(lead, 'Which relay plan should we pick?'),
      await add(lead, 'Pick the relay plan', { newItem: { reason: 'this one is for Asia' } }),
      await add(human, 'Pick the relay plan'),
    ];
    expect(new Set([first, ...others].map(each => each.id)).size).toBe(4);
  });

  test('a ferret’s put is written whatever it left as it was, with or without a word about it', async () => {
    const lead = agentIn('f-ag-2');
    const topic = await topicOf(lead, 'Key work');
    const made = jsonBody(
      await send('POST', '/v1/agendas', lead, { agenda: agenda(topic, 'Rotate the key', { rounds: [CHOICE] }) }),
    ) as { id: string };
    const read = async () =>
      jsonBody(await send('GET', `/v1/agendas/${made.id}`, human)) as { etag: string; agenda: Record<string, unknown> };
    for (const [who, premise, stillTrue] of [
      [lead, 'A new reason.', undefined],
      [lead, 'A newer reason.', ['context', 'whereWeAre', 'options', 'recommendation']],
      [human, 'Owner words.', undefined],
    ] as const) {
      const now = await read();
      const rounds = (now.agenda.rounds as Record<string, unknown>[]).map(({ reply: _reply, ...round }) => round);
      const { state: _state, ...body } = { ...now.agenda, premise, rounds } as Record<string, unknown>;
      const put = await send('PUT', `/v1/agendas/${made.id}`, who, { etag: now.etag, agenda: body, stillTrue });
      expect([put.status, put.status === 200 ? '' : put.body]).toEqual([200, '']);
      expect((await read()).agenda).toMatchObject({ premise, context: 'Some context.', whereWeAre: 'Where we are.' });
    }
  });
});

describe('a ferret’s whole write of a choice round names the options and recommendation it kept', () => {});

describe('the reason is text like any other', () => {
  test('a reason the store cannot keep refuses the raise and makes no object', async () => {
    const lead = agentIn('f-ag-9');
    const topic = await topicOf(lead, 'Reason work');
    const refused = await send('POST', '/v1/agendas', lead, {
      agenda: agenda(topic, 'Bad reason'),
      newItem: { reason: 'bad \u0000 reason' },
    });
    expect(refused.status).toBe(400);
    const listed = JSON.stringify(jsonBody(await send('GET', '/v1/agendas', human)));
    expect(listed).not.toContain('Bad reason');
  });
});

describe('a question the machine raises by its own rule', () => {
  test('with its own reason it is made beside the first; without one the same question goes onto one that is open', async () => {
    const lead = agentIn('f-ag-split');
    const topic = await topicOf(lead, 'Big topic');
    const asked = agenda(topic, 'Pick the big plan', { rounds: [CHOICE] });
    const add = async (more: object = {}) =>
      (jsonBody(await send('POST', '/v1/agendas', lead, { agenda: asked, ...more })) as { id: string }).id;
    const first = await add();
    const split = await add({ newItem: { reason: 'split of A1 into “Small”' } });
    expect(split).not.toBe(first);
    // Both ask it now: it goes onto one of them, and no third is made.
    expect([first, split]).toContain(await add());
  });
});
