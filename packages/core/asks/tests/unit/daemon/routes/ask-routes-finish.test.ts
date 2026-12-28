import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from './support.ts';

const NOW = () => new Date().toISOString();
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;
const RAISER = 'f-route-fin';
const OTHER = 'f-route-other';

let rig: AsksRig;
let topics: TopicsService;
let viaTopics: ReturnType<typeof routeDispatcher>;
let viaAsks: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
  });
  viaTopics = routeDispatcher(topicRoutes(topics, undefined, false));
  viaAsks = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => `callsign-${id}` },
        focus: { focusOf: async () => null },
        reach: { mayTouch: async (caller, target) => caller === target, startedByWarden: async () => false },
        finishAgenda: (ref, result, meta, ack) => topics.finishAgenda(ref, result, meta, ack),
      },
      { now: NOW },
    ),
  );
});
afterAll(async () => await rig.dispose());

const raiseItem = async (): Promise<string> => {
  const who = agentIn(RAISER);
  const topic = (
    jsonBody(
      await viaTopics({
        method: 'POST',
        path: '/v1/topics',
        headers: who as never,
        body: JSON.stringify({ topic: { title: 'Finish by route', premise: 'P', tabs: [] } }),
      }),
    ) as { id: string }
  ).id;
  const made = await viaTopics({
    method: 'POST',
    path: '/v1/agendas',
    headers: who as never,
    body: JSON.stringify({
      item: itemFile({
        topic,
        title: 'A job',
        type: 'choice',
        options: [{ label: 'Small' }, { label: 'Large' }],
        recommended: 'Small',
        why: 'It is cheaper.',
        about: 'Why it matters.',
        where: 'Where it stands.',
        need: 'not-needed',
        tabs: 'not-needed',
        after: 'It will be done.',
      }),
    }),
  });
  expect([made.status, made.status === 200 ? '' : JSON.stringify(made.body)]).toEqual([200, '']);
  return (jsonBody(made) as { id: string }).id;
};

const resolveWith = async (who: object, id: string, ferret = RAISER, over: Record<string, unknown> = {}) =>
  await viaAsks({
    method: 'POST',
    path: `/v1/ferrets/${ferret}/agenda`,
    headers: who as never,
    body: JSON.stringify({ action: 'resolve', id, result: 'We went with the small one.', ...over }),
  });

const stateOf = async (id: string) =>
  jsonBody(await viaTopics({ method: 'GET', path: `/v1/agendas/${id}`, headers: human as never })) as {
    state: string;
    agenda: { whereWeAre: string; rounds: { action: { type: string } }[] };
  };

describe('done --result on an agenda item, through the agenda route', () => {
  test('the ferret that raised it finishes it: the topics part writes the Got it as the next round', async () => {
    const id = await raiseItem();
    const done = await resolveWith(agentIn(RAISER), id);
    expect([done.status, done.status === 200 ? '' : JSON.stringify(done.body)]).toEqual([200, '']);
    const read = await stateOf(id);
    // He never answered the choice: the same round becomes a Got it that says so and carries the result; the item stays open.
    expect(read.state).toBe('open');
    expect(read.agenda.rounds).toHaveLength(1);
    expect(read.agenda.rounds.at(-1)?.action.type).toBe('got-it');
    expect(read.agenda.whereWeAre).toContain('You did not answer this:');
    expect(read.agenda.whereWeAre).toContain('We went with the small one.');
  });

  test('what they decided by a press and could not be done comes back with ack; ack without a result is refused', async () => {
    const id = await raiseItem();
    const { etag } = (await stateOf(id)) as unknown as { etag: string };
    const answered = await viaTopics({
      method: 'POST',
      path: `/v1/agendas/${id}/answer`,
      headers: human as never,
      body: JSON.stringify({ etag, reply: { type: 'choice', choice: 'small' } }),
    });
    expect(answered.status).toBe(200);
    const bare = await resolveWith(agentIn(RAISER), id, RAISER, { result: undefined, ack: true });
    expect([bare.status, JSON.stringify(bare.body)]).toEqual([
      400,
      expect.stringContaining('--ack and --no-ack go with --result'),
    ] as never);
    expect((await resolveWith(agentIn(RAISER), id, RAISER, { ack: true })).status).toBe(200);
    expect(await stateOf(id)).toMatchObject({ state: 'open', waiting: 'owner' });
  });

  test('only the ferret that raised it may finish it with a result: the owner and another ferret are refused, and nothing changes', async () => {
    const id = await raiseItem();
    const before = JSON.stringify(await stateOf(id));
    const byOwner = await resolveWith(human, id);
    expect([byOwner.status, JSON.stringify(byOwner.body)]).toEqual([
      403,
      expect.stringContaining('only the ferret that raised an item finishes it with --result'),
    ] as never);
    const byOther = await resolveWith(agentIn(OTHER), id, OTHER);
    expect([404, 403]).toContain(byOther.status);
    expect(JSON.stringify(await stateOf(id))).toBe(before);
  });
});
