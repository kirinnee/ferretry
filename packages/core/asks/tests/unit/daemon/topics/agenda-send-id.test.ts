/**
 * THE PAGE KNOWS THE ID OF THE CARD BEFORE IT SENDS. An agenda round's reply is delivered to its ferret as one mailbox send whose id is
 * `deliver:` and the answer id, which the daemon makes from the agenda and the round alone. The page works the same id out from what it read
 * (the agenda's id and how many rounds it holds) with the browser's own SHA-256; this holds the page's id against the id of the REAL
 * delivery the real daemon wrote, after one round and after three.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { agendaAnswerPreimage, answerIdFromDigest, deliverySendId } from '../../../../contract/v2/agenda-answer-id.ts';
import { agendaAnswerId } from '../../../../daemon/lib/agenda-answers.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  rig
    .service()
    .view(LEAD)
    .registerSource({ apply: async () => 'applied' as const } as never);
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: unknown, body?: unknown) =>
  await call({
    method,
    path,
    query: [],
    headers: who as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'now', label: 'Ship now' },
    { id: 'monday', label: 'Ship Monday' },
  ],
  recommended: 'monday',
  why: 'Friday deploys are risky.',
};
const agendaBody = (topic: string, rounds: number) => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds: Array.from({ length: rounds }, (_, at) => ({ action: CHOICE, after: `Round ${at + 1}.` })),
  links: { tasks: [], artifacts: [] },
});

/** What the PAGE does: the browser's own SHA-256 over the shared preimage. */
const pageSendId = async (agenda: string, rounds: number): Promise<string> => {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(agendaAnswerPreimage(agenda, rounds - 1)),
  );
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return deliverySendId(answerIdFromDigest(hex));
};

/** The deliveries the daemon queued for the ferret, by their send ids. */
const queuedSends = async (): Promise<readonly string[]> => {
  const read = await rig
    .db()
    .read<{ effect_id: string }>("SELECT effect_id FROM outbox WHERE kind = 'deliver' ORDER BY rowid");
  if (!read.ok) throw new Error(`read failed: ${read.error.kind}`);
  return read.value.map(row => row.effect_id);
};

test('the page works out the id of the real delivery, after one round and after three', async () => {
  const topic = jsonBody(
    await send('POST', '/v1/topics', agentIn(LEAD), {
      topic: { title: 'Release 5', premise: 'We ship 5.0.', context: '', tabs: [] },
      newItem: { reason: 'fixture' },
    }),
  ) as { id: string };
  const created = await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: agendaBody(topic.id, 1) });
  expect([created.status, created.status === 200 ? '' : created.body]).toEqual([200, '']);
  const agenda = jsonBody(created) as { id: string; etag: string };
  // One round, then the ferret writes the next after the reply: the same agenda holds two rounds, then three.
  for (const rounds of [1, 2, 3]) {
    // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
    const read = jsonBody(await send('GET', `/v1/agendas/${agenda.id}`, human)) as any;
    if (rounds > 1) {
      const next = await send('PUT', `/v1/agendas/${agenda.id}`, agentIn(LEAD), {
        etag: read.etag,
        agenda: agendaBody(topic.id, rounds),
      });
      expect([next.status, next.status === 200 ? '' : next.body]).toEqual([200, '']);
    }
    // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
    const fresh = jsonBody(await send('GET', `/v1/agendas/${agenda.id}`, human)) as any;
    const before = await queuedSends();
    const answered = await send('POST', `/v1/agendas/${agenda.id}/answer`, human, {
      etag: fresh.etag,
      reply: { type: 'choice', choice: 'now' },
    });
    expect([answered.status, answered.status === 200 ? '' : answered.body]).toEqual([200, '']);
    const queued = (await queuedSends()).filter(id => !before.includes(id));
    expect(queued).toEqual([await pageSendId(agenda.id, rounds)]);
    // …and it is the daemon's own function that the shared pieces rebuild.
    expect(queued[0]).toBe(deliverySendId(agendaAnswerId(agenda.id, rounds - 1)));
  }
});

test('the id of a round is fixed: the VALUE is written down, so that a change of the rule turns this red', () => {
  // made by `printf 'agenda\0A12\0%s' 2 | sha256sum | cut -c1-24` and by bun: the same
  expect(String(agendaAnswerId('A12', 2))).toBe('an_49ad09a06adfc548f00ca6ea');
  expect(deliverySendId(String(agendaAnswerId('A12', 2)))).toBe('deliver:an_49ad09a06adfc548f00ca6ea');
  expect(agendaAnswerPreimage('A12', 2)).toBe('agenda\u0000A12\u00002');
});
