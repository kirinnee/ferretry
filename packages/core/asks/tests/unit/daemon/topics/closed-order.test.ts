/**
 * THE CLOSED LIST IS PAGED IN THE ORDER IT IS SHOWN (review 4042 r1, item 1). Asks lists a topic's closed agendas newest END first (ties by
 * id), and a page goes on from a PLACE in that order (`<instant>~A12`), never from an id: an agenda closed late (a low id closed last) is the
 * newest event and belongs on the first page, and a cursor does not move when something closes after it was read.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { parseClosedCursor } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
let tick = 0;
/** One shared counting clock; `hold` pins it so two closes happen at the very same instant. */
let held: string | undefined;
const clock = (): string => {
  if (held !== undefined) return held;
  tick += 1;
  return new Date(Date.parse('2026-12-08T12:00:00.000Z') + tick * 1_000).toISOString();
};

beforeAll(async () => {
  rig = await asksRig({ now: clock });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: clock },
    publish: { changed: payload => void rig.published.changed.push(payload) },
    activity: ((key: string) => (key === 'loops' ? { active: async () => [] } : 'unavailable')) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: unknown, body?: unknown) =>
  await call({
    method,
    path: path.split('?')[0] as string,
    query: [...new URLSearchParams(path.split('?')[1] ?? '')],
    headers: who as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const agendaBody = (topic: string, title: string) => ({
  title,
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds: [{ action: { type: 'got-it' }, after: 'Closed.' }],
  links: { tasks: [], artifacts: [] },
});
const make = async (path: string, body: unknown): Promise<{ id: string; etag: string }> => {
  const made = await send('POST', path, agentIn(LEAD), body);
  expect(made.status).toBe(200);
  return jsonBody(made) as { id: string; etag: string };
};
const newTopic = async (): Promise<string> =>
  (await make('/v1/topics', { topic: { title: 'Release 5', premise: 'We ship 5.0.', context: '', tabs: [] } })).id;
const close = async (id: string, reason = 'withdrawn'): Promise<void> =>
  await rig
    .service()
    .view('asks')
    .close(id as never, { reason: reason as never }, { requestId: `close-${id}-${reason}`, by: 'host' });

interface Page {
  agendas: { id: string; closedAt?: string }[];
  next?: string;
}
const closedPage = async (topic: string, query = ''): Promise<Page> => {
  const read = await send('GET', `/v1/agendas?topic=${topic}&state=closed${query}`, human);
  expect(read.status).toBe(200);
  return jsonBody(read) as unknown as Page;
};
const readTopic = async (id: string) =>
  jsonBody(await send('GET', `/v1/topics/${id}`, human)) as { agendas: { id: string }[]; moreClosed?: string };

describe('the closed list is paged in the order the Log shows it', () => {
  test('an agenda closed LAST, whatever its id, is on the first page; nothing is skipped across the pages', async () => {
    const topic = await newTopic();
    const low = await make('/v1/agendas', { agenda: agendaBody(topic, 'raised first') });
    const rest: string[] = [];
    for (let at = 0; at < 20; at += 1) {
      const made = await make('/v1/agendas', { agenda: agendaBody(topic, `later ${String(at)}`) });
      rest.push(made.id);
      await close(made.id);
    }
    await close(low.id);

    const read = await readTopic(topic);
    // The newest event is the late closure of the LOWEST id: first, then the other nineteen newest, and one more behind it.
    expect(read.agendas.map(each => each.id)).toEqual([low.id, ...rest.slice(1).reverse()]);
    expect(read.moreClosed).toBeDefined();
    const next = await closedPage(topic, `&before=${encodeURIComponent(read.moreClosed as string)}`);
    expect(next.agendas.map(each => each.id)).toEqual([rest[0] as string]);
    expect(next.next).toBeUndefined();
  });

  test('a page goes on from where it ended, whatever closes meanwhile: every agenda once, in closing order', async () => {
    const topic = await newTopic();
    const made: string[] = [];
    for (let at = 0; at < 7; at += 1)
      made.push((await make('/v1/agendas', { agenda: agendaBody(topic, `a${String(at)}`) })).id);
    for (const id of [made[3], made[0], made[5], made[1], made[6], made[2], made[4]] as string[]) await close(id);
    const order = [made[4], made[2], made[6], made[1], made[5], made[0], made[3]] as string[];

    const first = await closedPage(topic, '&limit=3');
    expect(first.agendas.map(each => each.id)).toEqual(order.slice(0, 3));
    expect(first.next).toBeDefined();
    // Something else closes after the first page was read: the cursor is a place, so the next page is exactly the rows below it.
    const another = await make('/v1/agendas', { agenda: agendaBody(topic, 'another') });
    await close(another.id);
    const second = await closedPage(topic, `&limit=3&before=${encodeURIComponent(first.next as string)}`);
    expect(second.agendas.map(each => each.id)).toEqual(order.slice(3, 6));
    const third = await closedPage(topic, `&limit=3&before=${encodeURIComponent(second.next as string)}`);
    expect(third.agendas.map(each => each.id)).toEqual(order.slice(6));
    expect(third.next).toBeUndefined();
    // And the place says when and which: the instant the last row ended, then its id.
    const place = parseClosedCursor(first.next as never);
    expect(`A${String(place.id)}`).toBe(order[2] as string);
    expect(place.at).toBe(first.agendas[2]?.closedAt as string);
  });

  test('two that ended at the very same instant are ordered by id, newest id first, and never split across pages', async () => {
    const topic = await newTopic();
    const ids = [
      (await make('/v1/agendas', { agenda: agendaBody(topic, 'x') })).id,
      (await make('/v1/agendas', { agenda: agendaBody(topic, 'y') })).id,
      (await make('/v1/agendas', { agenda: agendaBody(topic, 'z') })).id,
    ] as [string, string, string];
    held = '2026-12-09T09:00:00.000Z';
    try {
      for (const id of ids) await close(id);
    } finally {
      held = undefined;
    }
    const first = await closedPage(topic, '&limit=2');
    expect(first.agendas.map(each => each.id)).toEqual([ids[2], ids[1]]);
    const second = await closedPage(topic, `&limit=2&before=${encodeURIComponent(first.next as string)}`);
    expect(second.agendas.map(each => each.id)).toEqual([ids[0]]);
  });

  test('the closed list takes a closed place and nothing else; every other list takes an id', async () => {
    const topic = await newTopic();
    const bad = async (path: string): Promise<number> => (await send('GET', path, human)).status;
    expect(await bad(`/v1/agendas?topic=${topic}&state=closed&before=A5`)).toBe(400);
    expect(await bad(`/v1/agendas?topic=${topic}&state=closed&before=nope`)).toBe(400);
    expect(await bad(`/v1/agendas?topic=${topic}&state=open&before=2026-12-09T09:00:00.000Z~A5`)).toBe(400);
    expect(await bad(`/v1/agendas?topic=${topic}&state=open&before=A99999`)).toBe(200);
    expect(await bad(`/v1/agendas?topic=${topic}&state=closed&before=2026-12-09T09:00:00.000Z~A5`)).toBe(200);
  });
});
