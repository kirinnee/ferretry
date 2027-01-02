/**
 * What `GET /v1/agendas?ferret=<id>` gives (the ferret's own items and its open topics in ONE core read, what `fy agenda all` is built on): the
 * items with their topic, the answered ones he left with the ferret (never a Got it), a Request marked as one, the open topics each as a
 * topic read gives it, a topic that cannot be read named without taking the others with it, a list cut at a cap, and a ferret that
 * reads only its own. With the Topics plugin off the topics are left out and the answer says why.
 */
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const OTHER = 'f-other';

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
let on = true;
let seq = 0;

beforeAll(async () => {
  rig = await asksRig({ now: () => new Date().toISOString() });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
    topicsLive: () => on,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) => {
  seq += 1;
  return await call({
    method,
    path: path.split('?')[0] as string,
    query: [...new URLSearchParams(path.split('?')[1] ?? '')],
    headers: { ...who, 'x-fy-request-id': `own-${seq}` } as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};
const good = (response: Awaited<ReturnType<typeof send>>): never => {
  expect([response.status, response.status === 200 ? '' : response.body]).toEqual([200, '']);
  return jsonBody(response) as never;
};

const topicBody = (title: string) => ({
  title,
  premise: `Why ${title} exists.`,
  context: '',
  tabs: [{ id: 'status', title: 'Status', type: 'markdown', body: `# Status\n\n${title} is moving.\n` }],
});
const makeTopic = async (title: string, who: object = agentIn(LEAD)): Promise<{ id: string }> =>
  good(await send('POST', '/v1/topics', who, { topic: topicBody(title), newItem: { reason: 'fixture' } }));
const CHOICE = {
  action: {
    type: 'choice',
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ],
    recommended: 'yes',
    why: 'Safe.',
  },
  after: 'Carry on.',
};
const agenda = (topic: string, title: string, round: unknown = CHOICE) => ({
  title,
  topic,
  premise: `Pick one for ${title}.`,
  whereWeAre: 'Waiting on you.',
  rounds: [round],
  links: { tasks: [], artifacts: [] },
});
const makeAgenda = async (topic: string, title: string, round?: unknown): Promise<{ id: string }> =>
  good(
    await send('POST', '/v1/agendas', agentIn(LEAD), {
      agenda: agenda(topic, title, round),
      newItem: { reason: 'a different question from the others' },
    }),
  );
const answer = async (id: string, reply: unknown): Promise<void> => {
  const read = good(await send('GET', `/v1/agendas/${id}`, agentIn(LEAD))) as { etag: string };
  const done = await send('POST', `/v1/agendas/${id}/answer`, human, { etag: read.etag, reply });
  expect([done.status, done.status === 200 ? '' : done.body]).toEqual([200, '']);
};
type Own = {
  agendas: { id: string; state: string; topic?: string; request?: true }[];
  topics?: { id: string; agendas: { id: string }[] }[];
  topicsOff?: true;
  topicsUnread?: { id: string; title: string }[];
  topicsMore?: true;
};
const own = async (who: object = agentIn(LEAD), ferret = LEAD) =>
  good(await send('GET', `/v1/agendas?ferret=${ferret}`, who)) as Own;

describe('GET /v1/agendas?ferret= over the real store', () => {
  test('the ferret’s items with their topic, an item on none, a quiet topic, and the topics each with what is on it', async () => {
    on = true;
    const busy = await makeTopic('Release plan');
    const quiet = await makeTopic('Silent harbour');
    const item = await makeAgenda(busy.id, 'Which day ships?');
    // An item raised while topics are off stands on none (stored under its own id): the answer leaves its topic out.
    on = false;
    const alone = good(
      await send('POST', '/v1/agendas', agentIn(LEAD), {
        item: itemFile({
          title: 'Is the roof on?',
          type: 'todo',
          about: 'The roof.',
          where: 'The frame is up.',
          need: 'Tick it.',
          tabs: 'not-needed',
          steps: [{ id: 'roof', text: 'Check the roof' }],
          after: 'Then paint.',
        }),
      }),
    ) as { id: string };
    on = true;
    const read = await own();
    expect(read.topicsOff).toBeUndefined();
    const items = new Map(read.agendas.map(each => [each.id, each]));
    expect(items.get(item.id)?.topic).toBe(busy.id);
    expect(items.has(alone.id)).toBe(true);
    expect(items.get(alone.id)?.topic).toBeUndefined();
    const byId = new Map((read.topics ?? []).map(each => [each.id, each]));
    expect(byId.get(busy.id)?.agendas.map(each => each.id)).toContain(item.id);
    expect(byId.get(quiet.id)?.agendas).toEqual([]);
    // The owner may read any ferret's; the other ferret is refused.
    expect((await own(human)).agendas.length).toBe(read.agendas.length);
    expect((await send('GET', `/v1/agendas?ferret=${LEAD}`, agentIn(OTHER))).status).toBe(403);
    // No topic and no ferret is the refusal it always was.
    expect((await send('GET', '/v1/agendas', agentIn(LEAD))).status).toBe(400);
  });

  test('an answered item is listed for the ferret, a Got it he pressed is not, and a Request is marked as one', async () => {
    on = true;
    const topic = await makeTopic('Cache decisions');
    const choice = await makeAgenda(topic.id, 'Keep the cache?');
    const gotIt = await makeAgenda(topic.id, 'Seen the cache notes?', { action: { type: 'got-it' }, after: 'Done.' });
    await answer(choice.id, { type: 'choice', choice: 'yes' });
    await answer(gotIt.id, { type: 'got-it' });
    const raw = new Database(rig.path);
    raw.exec('PRAGMA busy_timeout = 5000');
    const open = await makeAgenda(topic.id, 'Which cache size?');
    raw
      .prepare(
        "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, '{}', 'request', '2999-01-01T00:00:00.000Z', 'own-1')",
      )
      .run(Number(open.id.slice(1)));
    raw.close();
    const read = await own();
    const item = (id: string) => read.agendas.find(each => each.id === id);
    expect(item(choice.id)?.state).toBe('answered');
    expect(item(gotIt.id)).toBeUndefined();
    expect(item(open.id)?.request).toBe(true);
    expect(item(choice.id)?.request).toBeUndefined();
  });

  test('a topic that cannot be read is named in topicsUnread and the others still come', async () => {
    on = true;
    const broken = await makeTopic('Broken page');
    const fine = await makeTopic('Fine page');
    const raw = new Database(rig.path);
    raw.exec('PRAGMA busy_timeout = 5000');
    raw.prepare('UPDATE ask_objects SET body_json = ? WHERE ask_id = ?').run('{not json', Number(broken.id.slice(1)));
    raw.close();
    const read = await own();
    expect(read.topicsUnread?.map(each => each.id)).toContain(broken.id);
    expect(read.topics?.map(each => each.id)).toContain(fine.id);
    expect(read.topics?.map(each => each.id)).not.toContain(broken.id);
  });

  test('past the cap the first topics are read and topicsMore says there are more', async () => {
    on = true;
    const names = Array.from({ length: 52 }, (_, at) => `Cap topic ${at.toString(36).padStart(2, 'x')}`);
    for (const name of names) await makeTopic(name, agentIn('f-many'));
    const read = await own(agentIn('f-many'), 'f-many');
    expect(read.topicsMore).toBe(true);
    expect(read.topics?.length).toBe(50);
  });

  test('the topic list is walked page by page: a ferret whose topics stand after the first 200 of the machine is found', async () => {
    on = true;
    // The list runs newest first, so the late ferret's topic is made BEFORE the 205 of another ferret: they fill the first page and it stands behind.
    const late = await makeTopic('The late topic of the late ferret', agentIn('f-late'));
    for (let at = 0; at < 205; at++)
      await makeTopic(`Filler topic ${at.toString(36).padStart(3, 'z')}`, agentIn('f-filler'));
    const read = await own(agentIn('f-late'), 'f-late');
    expect(read.topics?.map(each => each.id)).toEqual([late.id]);
    expect(read.topicsMore).toBeUndefined();
  });

  test('with the Topics plugin off the topics are left out and the answer says why; the items still come', async () => {
    on = false;
    try {
      const read = await own();
      expect(read.topics).toBeUndefined();
      expect(read.topicsOff).toBe(true);
      expect(read.agendas.length).toBeGreaterThan(0);
    } finally {
      on = true;
    }
  });

  test('the service wrappers: near topics and open ones, whether a request made a topic, and what a topic holds', async () => {
    on = true;
    const topic = await makeTopic('Wrapper checks');
    expect(Array.isArray(await topics.nearTopics(LEAD))).toBe(true);
    expect(Array.isArray(await topics.nearOpen(LEAD))).toBe(true);
    expect(await topics.madeItsTopic(LEAD, 'never-made')).toBe(false);
    const made = await makeAgenda(topic.id, 'Anything in it?');
    const listed = await topics.agendasOf(Number(topic.id.slice(1)), undefined);
    expect(listed.agendas.map(each => String(each.id))).toContain(made.id);
  });

  test("a list of the items of a topic says whose each is, also the lead's own, and leaves it out for an item no ferret made", async () => {
    on = true;
    const topic = await makeTopic('Whose is it');
    const lead = await makeAgenda(topic.id, 'The lead asks');
    const nobody = good(
      await send('POST', '/v1/agendas', human, {
        agenda: agenda(topic.id, 'The owner wrote it'),
        newItem: { reason: 'a different question from the others' },
      }),
    ) as { id: string };
    const listed = await topics.agendasOf(Number(topic.id.slice(1)), undefined);
    const whose = (id: string) => listed.agendas.find(each => String(each.id) === id);
    expect(whose(lead.id)).toMatchObject({ whose: LEAD });
    expect(whose(lead.id)).not.toHaveProperty('from');
    expect(whose(nobody.id)).toBeDefined();
    expect(whose(nobody.id)).not.toHaveProperty('whose');
  });
});
