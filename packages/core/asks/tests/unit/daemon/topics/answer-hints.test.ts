import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ANSWER_ON_ITEM, agendaDiscussMessage } from '../../../../contract/index.ts';
import { renderAgendaList } from '../../../../cli/lib/item-render.ts';
import { agentItem, snapshot } from '../../cli/fixtures.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { comparedOfDocument, unchangedFields } from '../../../../daemon/lib/unchanged.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';
import cli from '../../../../cli/index.ts';
import manifest from '../../../../manifest.ts';

/**
 * "Answer the owner on the item" is taught in six places. Each says it with ONE sentence ({@link ANSWER_ON_ITEM}), and what that sentence
 * teaches is RUN here through the real door: the new kind takes the answer in `where` and refuses an `answer:` key, so a hint that still
 * said "add an `answer:` line" would send a ferret to an exit 1.
 */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
let old: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
  old = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => `callsign-${id}` },
        focus: { focusOf: async () => null },
        near: false,
        reach: { mayTouch: async (caller, target) => caller === target, startedByWarden: async () => false },
      },
      { now: NOW },
    ),
  );
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const CHOICE_ITEM = (topic: string, over: Record<string, unknown> = {}) =>
  itemFile({
    topic,
    title: 'Pick a relay',
    type: 'choice',
    options: [{ label: 'Small' }, { label: 'Large' }],
    recommended: 'Small',
    why: 'It is cheaper.',
    about: 'The relay size is open.',
    where: 'Both sizes fit the budget.',
    need: 'not-needed',
    tabs: 'not-needed',
    after: 'The relay is ordered.',
    ...over,
  });

const raise = async (who: string) => {
  const topic = (
    jsonBody(
      await send('POST', '/v1/topics', agentIn(who), { topic: { title: `Hints ${who}`, premise: 'P', tabs: [] } }),
    ) as {
      id: string;
    }
  ).id;
  const made = await send('POST', '/v1/agendas', agentIn(who), { item: CHOICE_ITEM(topic) });
  expect([made.status, made.status === 200 ? '' : JSON.stringify(made.body)]).toEqual([200, '']);
  const { id, etag } = jsonBody(made) as { id: string; etag: string };
  return { topic, id, etag };
};
const readOf = async (id: string) =>
  jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as {
    etag: string;
    state: string;
    agenda: { whereWeAre: string };
    page?: unknown;
  };

/** The put a ferret writes from a hint: the item with the answer where the hint says; the unchanged fields named as the refusal asks. */
const put = async (who: string, id: string, etag: string, item: object) => {
  const first = await send('PUT', `/v1/agendas/${id}`, agentIn(who), { etag, item });
  if (first.status === 200) return first;
  const named = /--still-true ([a-zA-Z,:]+)/u.exec(JSON.stringify(first.body))?.[1];
  if (named === undefined) return first;
  return await send('PUT', `/v1/agendas/${id}`, agentIn(who), { etag, item, stillTrue: named.split(',') });
};

describe('the one sentence', () => {
  test('names the three places an answer goes: where, why for a -k info item, an answer: line only without type:', () => {
    expect(ANSWER_ON_ITEM).toContain('in `where`');
    expect(ANSWER_ON_ITEM).toContain('`-k info` item: in `why`');
    expect(ANSWER_ON_ITEM).toContain('an item without `type:`: in `context`, plus an `answer:` line');
  });

  test('the discussion message the owner starts holds it, and keeps the sentence the parser looks for', () => {
    const words = agendaDiscussMessage({ id: 'A7', quote: 'Pick a relay' } as never, 'why that size?', 'fy');
    expect(words).toContain(ANSWER_ON_ITEM);
    expect(words).toContain('. Reply in chat to clear it up; ');
  });

  test('the gone `fy agenda answer` says it', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const half = cli.build?.({
      manifest,
      client: { call: async () => ({}) as never, subscribe: () => () => {} },
      io: { out: text => out.push(text), err: text => err.push(text), isTty: false },
      env: { FY_SESSION_ID: 'f1' },
      readText: async () => '',
      clock: { now: () => ({}) as never, nowMs: () => 0 },
    });
    const verbs = half?.verbs as unknown as Record<string, (invocation: unknown) => Promise<number>>;
    expect(await verbs['agenda answer <id> <text...>']?.({ args: ['A7', 'it is east'], options: {} })).toBe(2);
    expect(err.join('')).toContain(ANSWER_ON_ITEM);
  });
});

describe('what the sentence teaches, run through the real door', () => {
  test('a new item takes the answer in where, stays open and waiting; an answer: key is refused', async () => {
    const who = 'f-hint-1';
    const made = await raise(who);
    const refused = await send('PUT', `/v1/agendas/${made.id}`, agentIn(who), {
      etag: made.etag,
      item: CHOICE_ITEM(made.topic, { where: 'It is the small one.', answer: 'It is the small one.' }),
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('Unrecognized key');
    expect(JSON.stringify(refused.body)).toContain('answer');

    const accepted = await put(
      who,
      made.id,
      made.etag,
      CHOICE_ITEM(made.topic, { where: 'It is the small one: it fits.' }),
    );
    expect([accepted.status, accepted.status === 200 ? '' : JSON.stringify(accepted.body)]).toEqual([200, '']);
    const after = await readOf(made.id);
    expect(after.state).toBe('open');
    expect(JSON.stringify(after)).toContain('It is the small one: it fits.');
  });

  test('an item he already answered: the same put, as type: got-it, takes the answer and it is open again for him', async () => {
    const who = 'f-hint-2';
    const made = await raise(who);
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: made.etag,
      reply: { type: 'choice', choice: 'small' },
    });
    expect(answered.status).toBe(200);
    const mid = await readOf(made.id);
    expect(mid.state).toBe('answered');
    const back = await put(
      who,
      made.id,
      mid.etag,
      CHOICE_ITEM(made.topic, {
        type: 'got-it',
        options: undefined,
        recommended: undefined,
        why: undefined,
        where: 'You asked why Small: it is the cheaper one.',
      }),
    );
    expect([back.status, back.status === 200 ? '' : JSON.stringify(back.body)]).toEqual([200, '']);
    const after = await readOf(made.id);
    expect(after.state).toBe('open');
    expect(JSON.stringify(after)).toContain('You asked why Small: it is the cheaper one.');
  });

  test('an item without type: takes the answer in context, plus an answer: line, and the app route shows it', async () => {
    const who = 'f-hint-3';
    const base = `/v1/ferrets/${who}/agenda`;
    const made = await old({
      method: 'POST',
      path: base,
      headers: agentIn(who) as never,
      body: JSON.stringify({
        action: 'add',
        subject: 'Where is the relay?',
        why: 'He asked which region.',
        howToResolve: 'Answer yes or no.',
        ask: { kind: 'multiple-choice', options: [{ label: 'Ship' }, { label: 'Hold' }, { label: 'Ask later' }] },
        newItem: { reason: 'a separate item of this test' },
      }),
    });
    expect([made.status, made.status === 200 ? '' : JSON.stringify(made.body)]).toEqual([200, '']);
    const items = (jsonBody(made) as { items: { id: string; subject: string }[] }).items;
    const id = (items.find(item => item.subject === 'Where is the relay?') as { id: string }).id;
    const read = async () =>
      (
        jsonBody(await old({ method: 'GET', path: `${base}/${id}/document`, headers: agentIn(who) as never })) as {
          document: Record<string, unknown>;
        }
      ).document;
    const before = await read();
    const written = { ...before, context: 'It is eu-west.', answer: 'It is eu-west.' };
    const put = await old({
      method: 'PUT',
      path: `${base}/${id}`,
      headers: agentIn(who) as never,
      body: JSON.stringify({
        ...written,
        stillTrue: unchangedFields(comparedOfDocument(before as never), comparedOfDocument(written as never)),
      }),
    });
    expect([put.status, put.status === 200 ? '' : JSON.stringify(put.body)]).toEqual([200, '']);
    // The answer stands in what the app's own routes give, not only in the database: the document, and the conversation the owner reads.
    expect((await read()).context).toBe('It is eu-west.');
    const conversation = await old({ method: 'GET', path: `${base}/${id}/conversation`, headers: human as never });
    expect(JSON.stringify(jsonBody(conversation))).toContain('It is eu-west.');
  });
});

describe("every hint's own output holds the sentence", () => {
  test('the list line for an item the owner wrote about, and for one he replied to', () => {
    const discussed = renderAgendaList(
      snapshot([
        agentItem('A2', 'log in', {
          waitingOn: 'ferret',
          waitingFor: 'discussion',
          askedAt: '2026-07-31T09:10:00.000Z',
        }),
      ]),
    );
    expect(discussed).toContain("ferret's turn: the owner wrote about this");
    expect(discussed).toContain(ANSWER_ON_ITEM);
    const replied = renderAgendaList(
      snapshot([
        { ...agentItem('A3', 'pick a region'), parked: { reason: 'replied', at: '2026-07-31T09:10:00.000Z' } },
      ]),
    );
    expect(replied).toContain('waiting on you: the owner replied');
    expect(replied).toContain(ANSWER_ON_ITEM);
  });

  test('the old fy agenda answer, sent to the daemon, is refused as gone and says where the answer goes', async () => {
    const who = 'f-hint-4';
    const refused = await old({
      method: 'POST',
      path: `/v1/ferrets/${who}/agenda`,
      headers: agentIn(who) as never,
      body: JSON.stringify({ action: 'edit', id: 'A1', questionAnswer: 'it is east' }),
    });
    expect(refused.status).toBe(410);
    expect(JSON.stringify(refused.body)).toContain(ANSWER_ON_ITEM);
  });
});
