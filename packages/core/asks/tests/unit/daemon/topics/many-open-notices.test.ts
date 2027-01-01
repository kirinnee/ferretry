import { afterAll, beforeAll, expect, test } from 'bun:test';
import { RouteAgendaGateway } from '../../../../cli/lib/gateway.ts';
import { composeNoticeRequest } from '../../../../cli/lib/notify.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { MAX_OPEN_PER_FERRET } from '../../../../daemon/lib/store/statements.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * A FERRET WITH MORE THAN TWENTY OPEN NOTICES, over the real store, the real routes and the command line's own reader: the notices `fy notify`
 * writes stand on the list `fy agenda ls`, `show`, `history` and every act read, and that reader once refused more than twenty of them, after the
 * act had gone through. An ordinary item (`fy agenda add`) and its topic are not on that list at all.
 */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let list: ReturnType<typeof routeDispatcher>;
let items: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  list = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => id },
        focus: { focusOf: async () => null },
        near: false,
        reach: { mayTouch: async (caller, target) => caller === target, startedByWarden: async () => false },
      },
      { now: NOW },
    ),
  );
  items = routeDispatcher(
    topicRoutes(
      new TopicsService({
        store: rig.store(),
        asks: rig.service(),
        clock: { now: NOW },
        publish: { changed: () => undefined },
        activity: (() => ({ active: async () => [], runningOn: async () => 0 })) as never,
        ferretFacts: async () => ({ ended: false }),
      }),
    ),
  );
});
afterAll(async () => await rig.dispose());

/** The command line of `who`, over the real list routes. */
const commands = (ferret: string, who: object): RouteAgendaGateway =>
  new RouteAgendaGateway(
    {
      call: async (route: string, init?: { readonly body?: unknown; readonly headers?: object }) => {
        const answer = await list({
          method: route.split(' ')[0] as string,
          path: `/v1/ferrets/${ferret}/agenda`,
          headers: { ...who, ...init?.headers } as never,
          ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        });
        if (answer.status !== 200) throw new Error(`${route} answered ${answer.status}: ${String(answer.body)}`);
        return jsonBody(answer);
      },
    } as never,
    undefined,
  );

const notify = async (ferret: string, many: number): Promise<void> => {
  for (let at = 1; at <= many; at += 1) {
    const sent = await list({
      method: 'POST',
      path: `/v1/ferrets/${ferret}/agenda`,
      headers: { ...agentIn(ferret), 'x-fy-request-id': crypto.randomUUID() } as never,
      body: JSON.stringify(composeNoticeRequest([`Boat ${at} is in`], { body: `Boat ${at} came in today.` })),
    });
    expect([at, sent.status]).toEqual([at, 200]);
  }
};

const addItem = async (ferret: string): Promise<string> => {
  const made = await items({
    method: 'POST',
    path: '/v1/agendas',
    headers: { ...agentIn(ferret), 'x-fy-request-id': crypto.randomUUID() } as never,
    body: JSON.stringify({
      item: {
        newTopic: 'The new pier',
        title: 'Which wood for the pier?',
        type: 'choice',
        overview: [{ label: 'Context', text: 'The old pier is gone.' }],
        now: 'The old pier was taken away this week. Nothing is bought yet, and two ways are open.',
        tabs: 'not-needed',
        options: [
          { label: 'Oak', detail: 'It lasts.' },
          { label: 'Pine', detail: 'It is light.' },
        ],
        recommended: 'Oak',
        why: 'It lasts longer.',
        after: 'I buy it.',
      },
    }),
  });
  expect([made.status, made.status === 200 ? '' : String(made.body)]).toEqual([200, '']);
  return (jsonBody(made) as { id: string }).id;
};

test('23 open notices beside an ordinary item: the list is read, and every act says what it did', async () => {
  const FERRET = 'pier-weir';
  const own = commands(FERRET, agentIn(FERRET));
  const owner = commands(FERRET, human);
  await notify(FERRET, 23);
  const ordinary = await addItem(FERRET);
  const read = await own.snapshot(FERRET);
  expect([read.items.length, read.items.some(item => item.id === ordinary)]).toEqual([23, false]);
  const [first, second] = read.items.map(item => item.id);
  const until = new Date(Date.now() + 3_600_000).toISOString();
  expect((await owner.apply(FERRET, { action: 'snooze', id: first as never, until })).items).toHaveLength(23);
  expect((await owner.apply(FERRET, { action: 'unsnooze', id: first as never })).items).toHaveLength(23);
  const dismissed = await owner.apply(FERRET, { action: 'dismiss', id: first as never });
  expect([dismissed.items.length, dismissed.resolved.map(item => item.id)]).toEqual([22, [first as never]]);
  const done = await own.apply(FERRET, { action: 'resolve', id: second as never, note: 'It left again.' });
  expect(done.items).toHaveLength(21);
});

test('as many open notices as one ferret may hold: every one is on the list the command line reads', async () => {
  const FERRET = 'quay-weir';
  await notify(FERRET, MAX_OPEN_PER_FERRET);
  const read = await commands(FERRET, agentIn(FERRET)).snapshot(FERRET);
  expect(new Set(read.items.map(item => item.id)).size).toBe(MAX_OPEN_PER_FERRET);
});
