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
  test('a ferret’s agenda that repeats its own open one on the topic is refused; --new --reason passes', async () => {
    const lead = agentIn('f-ag-1');
    const topic = await topicOf(lead, 'Relay work');
    const first = await send('POST', '/v1/agendas', lead, { agenda: agenda(topic, 'Pick the relay plan') });
    expect(first.status).toBe(200);
    const id = (jsonBody(first) as { id: string }).id;
    const again = await send('POST', '/v1/agendas', lead, {
      agenda: agenda(topic, 'Which relay plan should we pick?'),
    });
    expect(again.status).toBe(400);
    expect(JSON.stringify(again.body)).toContain(`fy topic agenda put ${id} --file f`);
    const other = await send('POST', '/v1/agendas', lead, {
      agenda: agenda(topic, 'Pick the relay plan, again'),
      newItem: { reason: 'this one is for Asia' },
    });
    expect(other.status).toBe(200);
    expect((await send('POST', '/v1/agendas', human, { agenda: agenda(topic, 'Pick the relay plan') })).status).toBe(
      200,
    );
  });

  test('a ferret’s put names what it left as it was; an empty part is never named; the owner is not checked', async () => {
    const lead = agentIn('f-ag-2');
    const topic = await topicOf(lead, 'Key work');
    const made = jsonBody(await send('POST', '/v1/agendas', lead, { agenda: agenda(topic, 'Rotate the key') })) as {
      id: string;
      etag: string;
    };
    const read = async () =>
      jsonBody(await send('GET', `/v1/agendas/${made.id}`, human)) as { etag: string; agenda: Record<string, unknown> };
    const put = async (who: object, agendaBody: Record<string, unknown>, etag: string, stillTrue?: string[]) =>
      await send('PUT', `/v1/agendas/${made.id}`, who, {
        etag,
        agenda: agendaBody,
        ...(stillTrue === undefined ? {} : { stillTrue }),
      });
    const now = await read();
    const body = { ...(now.agenda as object), premise: 'A new reason.' } as Record<string, unknown>;
    delete body.state;
    const half = await put(lead, body, now.etag);
    expect(half.status).toBe(400);
    expect(JSON.stringify(half.body)).toContain('--still-true context,whereWeAre');
    expect(JSON.stringify(half.body)).toContain('topic agenda put');
    const claimsChanged = await put(lead, body, now.etag, ['premise', 'context', 'whereWeAre']);
    expect(claimsChanged.status).toBe(400);
    expect((await put(lead, body, now.etag, ['context', 'whereWeAre'])).status).toBe(200);
    const after = await read();
    expect((await put(human, { ...body, premise: 'Owner words.' }, after.etag)).status).toBe(200);
  });
});

describe('a ferret’s whole write of a choice round names the options and recommendation it kept', () => {
  test('the options of the round being rewritten are compared like the words', async () => {
    const lead = agentIn('f-ag-3');
    const topic = await topicOf(lead, 'Cache work');
    const choice = {
      action: {
        type: 'choice',
        options: [
          { id: 'one', label: 'Small cache' },
          { id: 'two', label: 'Large cache' },
        ],
        recommended: 'one',
        why: 'It is cheaper.',
      },
      after: 'It is set.',
    };
    const made = jsonBody(
      await send('POST', '/v1/agendas', lead, { agenda: agenda(topic, 'Pick the cache', { rounds: [choice] }) }),
    ) as { id: string };
    const read = jsonBody(await send('GET', `/v1/agendas/${made.id}`, human)) as {
      etag: string;
      agenda: Record<string, unknown>;
    };
    const rounds = (read.agenda.rounds as Record<string, unknown>[]).map(({ reply: _reply, ...round }) => round);
    const body = { ...read.agenda, premise: 'A new reason.', rounds };
    const refused = await send('PUT', `/v1/agendas/${made.id}`, lead, {
      etag: read.etag,
      agenda: body,
      stillTrue: ['context', 'whereWeAre'],
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('options');
    const ok = await send('PUT', `/v1/agendas/${made.id}`, lead, {
      etag: read.etag,
      agenda: body,
      stillTrue: ['context', 'whereWeAre', 'options', 'recommendation'],
    });
    expect(ok.status).toBe(200);
  });
});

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
  test('passes the near check with its own reason, once; the same title is still the same title', async () => {
    const lead = agentIn('f-ag-split');
    const topic = await topicOf(lead, 'Big topic');
    const first = await send('POST', '/v1/agendas', lead, { agenda: agenda(topic, 'Pick the big plan') });
    expect(first.status).toBe(200);
    const split = { agenda: agenda(topic, 'Pick the big plan now'), newItem: { reason: 'split of A1 into “Small”' } };
    const raisedOnce = await send('POST', '/v1/agendas', lead, split);
    expect(raisedOnce.status).toBe(200);
    const withoutReason = await send('POST', '/v1/agendas', lead, { agenda: agenda(topic, 'Pick the big plan') });
    expect(withoutReason.status).toBe(400);
  });
});
