/**
 * THE FIRST TAB OF AN ITEM, "Now", IS SHORT, over the real store and its real routes. A ferret's own item over 90 words is sent back; an item from
 * before the rule keeps every word and is answered as ever; and what the routes answer is what the contract says, which the page's own rows
 * (`plugins/agenda/tests/unit/app/features/short-first-tab.test.tsx`) are drawn from. Made-up words only.
 */
import { afterEach, expect, test } from 'bun:test';
import { AgendaBodySchema, AgendaRoundSchema, ItemPageSchema } from '../../../contract/v2/index.ts';
import { topicRoutes } from '../../../daemon/lib/routes/topic-routes.ts';
import { CHOICE, bodyOf, minutes, type RequestsRig, requestsRig } from '../../unit/daemon/requests/support.ts';
import { agentIn, human, routeDispatcher } from '../../unit/daemon/routes/support.ts';

let rig: RequestsRig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const ferret = agentIn('f-lead');
const CONTEXT =
  'Your garden page shows a map of the beds. On phones it takes six seconds to open, and you wanted two. Smaller pictures brought it to three, so only the map is left.';
const ABOUT = 'You wanted the garden page to open fast on every phone.';
const NEED = 'Shall the map go away?';
const AFTER = 'The page opens in two seconds the same evening.';
const counted = (...parts: readonly string[]): number => parts.join(' ').split(' ').length;
/** An item whose "Now" has exactly `words` words: what it is, how it stands (these words fill it up), what is needed. */
const itemOf = (words: number, context = CONTEXT) => {
  const left = words - counted(context, NEED);
  const where = Array.from({ length: left }, (_, at) => (at % 2 === 0 ? 'bed' : String(at))).join(' ');
  return {
    ...{ title: 'The map of the garden', type: 'choice', tabs: 'not-needed', after: AFTER },
    ...{ options: [{ label: 'Take it away' }, { label: 'Keep it' }], recommended: 'Take it away' },
    why: 'Nobody opens it on a phone.',
    overview: [{ label: 'You wanted', text: ABOUT }],
    now: [context, where, NEED].join('\n\n'),
  };
};

type Read = {
  readonly id: string;
  readonly etag: string;
  readonly agenda: { readonly rounds: readonly unknown[] };
  readonly page?: object;
};

const world = async () => {
  const made = await requestsRig({ topicsLive: () => false });
  rig = made;
  const today = routeDispatcher(topicRoutes(made.topics));
  let seq = 0;
  const ask = async (method: string, path: string, who: object, body?: unknown) => {
    seq += 1;
    const headers = { ...who, 'x-fy-request-id': `short-${String(seq)}` } as never;
    return await today({ method, path, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  };
  return {
    ask,
    raiseRequest: made.requests,
    /** The same store under the daemon from before the rule: its routes held no item back for its length. */
    before: async (item: object): Promise<string> => {
      const headers = { ...ferret, 'x-fy-request-id': 'from-before' };
      const answer = await made.send('POST', '/v1/agendas', headers, { item });
      expect([answer.status, answer.status === 200 ? '' : answer.body]).toEqual([200, '']);
      return (bodyOf(answer) as { id: string }).id;
    },
    read: async (id: string, who: object = human): Promise<Read> => {
      const answer = await ask('GET', `/v1/agendas/${id}`, who);
      expect(answer.status).toBe(200);
      return bodyOf(answer);
    },
    /** How many asks of any kind the database holds. */
    stored: async (): Promise<number> => {
      const sql = 'SELECT count(*) AS n FROM asks LIMIT 1';
      return (await made.rig.store().rows<{ n: number }>({ sql, params: [] }))[0]?.n ?? -1;
    },
  };
};

test('91 words of a ferret are sent back, new and anew, with their number, and nothing is stored; 90 go', async () => {
  const w = await world();
  const long = itemOf(91);
  // The same item sent again is sent back again: this is a limit, no hint that is given once.
  for (const _again of [1, 2]) {
    const answer = await w.ask('POST', '/v1/agendas', ferret, { item: long });
    expect(answer.status).toBe(400);
    expect(answer.body).toContain('now has 91 words and holds about 80');
  }
  expect(await w.stored()).toBe(0);

  const made = await w.ask('POST', '/v1/agendas', ferret, { item: itemOf(90) });
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  const { id } = bodyOf(made) as { id: string };
  const stored = await w.read(id);
  const anew = await w.ask('PUT', `/v1/agendas/${id}`, ferret, { etag: stored.etag, item: long });
  expect([anew.status, anew.body.includes('now has 91 words')]).toEqual([400, true]);
  expect(await w.read(id)).toEqual(stored);

  // What stands in a tab is not counted, and the owner is held to nothing.
  const tabs = [{ id: 'costs', title: 'Costs', body: 'One bed costs ten. '.repeat(60) }];
  const paged = await w.ask('POST', '/v1/agendas', ferret, {
    item: { ...itemOf(90), title: 'The beds by the wall', tabs },
    newItem: { reason: 'another question' },
  });
  expect([paged.status, paged.status === 200 ? '' : paged.body]).toEqual([200, '']);
  const theirs = await w.ask('POST', '/v1/agendas', human, { item: { ...long, title: 'My own long item' } });
  expect([theirs.status, theirs.status === 200 ? '' : theirs.body]).toEqual([200, '']);
});

test('an item from before the rule keeps every word: read, refused when written anew, and answered as ever', async () => {
  const w = await world();
  const context = `${CONTEXT} ${'The beds by the wall get no water after noon. '.repeat(7).trim()}`;
  const old = itemOf(150, context);
  const id = await w.before(old);
  for (const who of [human, ferret]) {
    const words = JSON.stringify(await w.read(id, who));
    for (const part of [ABOUT, ...old.now.split('\n\n'), AFTER])
      expect({ part, whole: words.includes(part) }).toEqual({ part, whole: true });
  }
  const read = await w.read(id);
  // Written anew by its ferret it has to be short, and until then the old words stand.
  const anew = await w.ask('PUT', `/v1/agendas/${id}`, ferret, { etag: read.etag, item: { ...old, why: 'Shorter.' } });
  expect([anew.status, anew.body.includes('now has 150 words')]).toEqual([400, true]);
  expect(await w.read(id)).toEqual(read);
  const { options } = (read.agenda as { rounds: { action: { options: { id: string }[] } }[] }).rounds[0]?.action ?? {
    options: [],
  };
  const said = await w.ask('POST', `/v1/agendas/${id}/answer`, human, {
    ...{ etag: read.etag, reply: { type: 'choice', choice: options[1]?.id } },
  });
  expect([said.status, said.status === 200 ? '' : said.body]).toEqual([200, '']);
});

test('what the routes answer, of an item and of a Request, is what the contract says', async () => {
  const w = await world();
  const stored = AgendaBodySchema.extend({ rounds: AgendaRoundSchema.array() });
  const item = itemOf(80);
  const made = await w.ask('POST', '/v1/agendas', ferret, { item });
  const plain = await w.read((bodyOf(made) as { id: string }).id);
  expect(stored.parse(plain.agenda)).toEqual(plain.agenda as never);
  expect(ItemPageSchema.parse(plain.page)).toEqual(plain.page as never);
  expect(plain.page).toMatchObject({ overview: item.overview });
  expect(plain.agenda).toMatchObject({ whereWeAre: item.now });

  const premise = 'The ferret wants to open the garden shed for one hour.';
  const raised = await w.raiseRequest.raise(
    'logins',
    {
      ...{ title: 'May it open the shed?', premise, round: CHOICE, waiting: 'f-lead' },
      request: {
        ...{ place: 'request', cause: 'unknown-device', default: 'deny', problemKey: 'shed', yes: ['allow'] },
        expiresAt: rig?.iso(minutes(10)) ?? '',
      },
    } as never,
    { requestId: 'may-it' as never },
  );
  const asked = await w.read((raised as { id: string }).id);
  expect(stored.parse(asked.agenda)).toEqual(asked.agenda as never);
  expect(asked).toMatchObject({ agenda: { premise }, request: { place: 'request', yes: ['allow'], default: 'deny' } });
  expect(asked.page).toBeUndefined();
});

test('an item with no lines over the tabs, or with words no page shows, is sent back to a ferret; the owner’s own is made and read', async () => {
  const w = await world();
  const { overview, ...bare } = itemOf(60);
  const more = { ...bare, overview: overview.map(line => ({ ...line, more: 'water them at noon' })) };
  for (const [item, says] of [
    [bare, 'overview is 1 to 3 lines of {label, text}'],
    [more, 'no page shows its'],
  ] as const) {
    const answer = await w.ask('POST', '/v1/agendas', ferret, { item });
    expect([answer.status, answer.body.includes(says)]).toEqual([400, true]);
  }
  expect(await w.stored()).toBe(0);
  for (const [item, stored] of [
    [{ ...bare, title: 'One with no lines' }, []],
    [{ ...more, title: 'One with more' }, more.overview],
  ] as const) {
    const made = await w.ask('POST', '/v1/agendas', human, { item });
    expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
    const read = await w.read((bodyOf(made) as { id: string }).id);
    expect((read.page as { overview?: unknown }).overview).toEqual(stored);
  }
});
