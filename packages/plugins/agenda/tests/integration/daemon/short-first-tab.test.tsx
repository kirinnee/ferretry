/**
 * THE FIRST TAB OF AN ITEM IS SHORT, over the real store and its real routes, with the item's page drawn from what those routes answered. A
 * ferret's own item over 90 words is sent back; an item from before the rule keeps every word and is answered as ever; and what a person ALLOWS
 * has what it rests on at its button, never in the tab "More". Made-up words only.
 */
import { afterEach, expect, test } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { topicRoutes } from '../../../../../core/asks/daemon/lib/routes/topic-routes.ts';
import {
  CHOICE,
  bodyOf,
  minutes,
  type RequestsRig,
  requestsRig,
} from '../../../../../core/asks/tests/unit/daemon/requests/support.ts';
import { agentIn, human, routeDispatcher } from '../../../../../core/asks/tests/unit/daemon/routes/support.ts';
import { AskPage } from '../../../app/features/agenda/ask-page.tsx';
import { mountShell, tableOf } from '../../support/app/agenda-mount.tsx';
import { askWorld, full } from '../../support/app/ask-world.ts';
import { parkLongWaits } from '../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let rig: RequestsRig | undefined;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  await rig?.dispose();
  mounted = undefined;
  rig = undefined;
});

const ferret = agentIn('f-lead');
const CONTEXT =
  'Your garden page shows a map of the beds. On phones it takes six seconds to open, and you wanted two. Smaller pictures brought it to three, so only the map is left.';
const ABOUT = 'You wanted the garden page to open fast on every phone.';
const NEED = 'Shall the map go away?';
const BASIS = 'The page was opened ten times on an old phone.';
const AFTER = 'The page opens in two seconds the same evening.';
const counted = (...parts: readonly string[]): number => parts.join(' ').split(' ').length;
/** An item whose four parts have exactly `words` words together: the words of `where` fill it up. */
const itemOf = (words: number, over: Record<string, unknown> = {}) => {
  const own = { context: CONTEXT, about: ABOUT, need: NEED, ...over };
  const left = words - counted(own.context, own.about, own.need);
  const where = Array.from({ length: left }, (_, at) => (at % 2 === 0 ? 'bed' : String(at))).join(' ');
  return {
    ...{ title: 'The map of the garden', type: 'choice', tabs: 'not-needed', basis: BASIS, after: AFTER },
    ...{ options: [{ label: 'Take it away' }, { label: 'Keep it' }], recommended: 'Take it away' },
    ...{ why: 'Nobody opens it on a phone.', ...own, where },
  };
};

type Read = { readonly id: string; readonly etag: string; readonly agenda: unknown; readonly page?: object };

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

/** The page of the item, drawn from what the daemon answered. */
const draw = async (read: Read, over: Parameters<typeof full>[1] = {}): Promise<HTMLElement> => {
  console.log(`DUMP ${JSON.stringify(read)}`); const machine = askWorld();
  const n = Number(read.id.slice(1));
  machine.daemon.asks[read.id] = full(n, { type: 'agenda', title: 'The map of the garden', ...over });
  machine.daemon.agendas[read.id] = read;
  mounted = await mountShell(<AskPage ask={read.id} onBack={() => undefined} runtime={tableOf(machine).runtime} />);
  return mounted.container as HTMLElement;
};
/** Whether `words` stand on the page above the answers, and in no tab that is not open. */
const readBeforeTheButton = (root: HTMLElement, words: string): boolean => {
  const holder = [...root.querySelectorAll<HTMLElement>('[data-ask-part]')].find(each =>
    each.textContent?.includes(words),
  );
  const answers = root.querySelector('.fy-ask-page__answers');
  if (holder === undefined || answers === null || holder.closest('[hidden]') !== null) return false;
  return Boolean(answers.compareDocumentPosition(holder) & Node.DOCUMENT_POSITION_PRECEDING);
};

test('91 words of a ferret are sent back, new and anew, with the words of each part, and nothing is stored; 90 go', async () => {
  const w = await world();
  const long = itemOf(91);
  const parts = (['context', 'about', 'where', 'need'] as const)
    .map(name => `${name} ${String(counted(long[name]))}`)
    .join(', ');
  // The same item sent again is sent back again: this is a limit, no hint that is given once.
  for (const _again of [1, 2]) {
    const answer = await w.ask('POST', '/v1/agendas', ferret, { item: long });
    expect(answer.status).toBe(400);
    expect(answer.body).toContain(`the first tab has 91 words (${parts}) and holds about 80`);
  }
  expect(await w.stored()).toBe(0);

  const made = await w.ask('POST', '/v1/agendas', ferret, { item: itemOf(90) });
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  const { id } = bodyOf(made) as { id: string };
  const stored = await w.read(id);
  const anew = await w.ask('PUT', `/v1/agendas/${id}`, ferret, { etag: stored.etag, item: long });
  expect([anew.status, anew.body.includes('the first tab has 91 words')]).toEqual([400, true]);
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

test('an item from before the rule keeps every word: read, drawn on the first tab and answered as ever', async () => {
  const w = await world();
  const context = `${CONTEXT} ${'The beds by the wall get no water after noon. '.repeat(7).trim()}`;
  const old = itemOf(150, { context });
  const id = await w.before(old);
  for (const who of [human, ferret]) {
    const words = JSON.stringify(await w.read(id, who));
    for (const name of ['context', 'about', 'where', 'need', 'basis', 'after'] as const)
      expect({ name, whole: words.includes(old[name]) }).toEqual({ name, whole: true });
  }
  const read = await w.read(id);
  const root = await draw(read);
  const first = root.querySelector('[data-item-pane="item:overview"]') as HTMLElement;
  expect(first.hidden).toBe(false);
  for (const name of ['context', 'about', 'where', 'need'] as const)
    expect({ name, drawn: first.textContent?.includes(old[name]) }).toEqual({ name, drawn: true });

  // Written anew by its ferret it has to be short, and until then the old words stand.
  const anew = await w.ask('PUT', `/v1/agendas/${id}`, ferret, { etag: read.etag, item: { ...old, why: 'Shorter.' } });
  expect([anew.status, anew.body.includes('the first tab has 150 words')]).toEqual([400, true]);
  expect(await w.read(id)).toEqual(read);
  const { options } = (read.agenda as { rounds: { action: { options: { id: string }[] } }[] }).rounds[0]?.action ?? {
    options: [],
  };
  const said = await w.ask('POST', `/v1/agendas/${id}/answer`, human, {
    ...{ etag: read.etag, reply: { type: 'choice', choice: options[1]?.id } },
  });
  expect([said.status, said.status === 200 ? '' : said.body]).toEqual([200, '']);
});

test('what a press ALLOWS is read at its button; of a plain question "Based on" stands in the tab "More"', async () => {
  const w = await world();
  const made = await w.ask('POST', '/v1/agendas', ferret, { item: itemOf(80) });
  const plain = await w.read((bodyOf(made) as { id: string }).id);
  const page = await draw(plain);
  expect(page.querySelector('[data-item-pane="item:more"]')?.textContent).toContain(BASIS);
  expect(readBeforeTheButton(page, BASIS)).toBe(false);
  await mounted?.unmount();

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
  const over = { title: 'May it open the shed?', raisedBy: 'daemon', raiser: 'logins' } as const;
  const alone = await draw(asked, over);
  expect(readBeforeTheButton(alone, premise)).toBe(true);
  expect(alone.querySelector('[data-item-pane="item:more"]')).toBeNull();
  await mounted?.unmount();

  // The same question with a "Based on" of its own.
  const rests = await draw({ ...asked, page: { ...plain.page, need: 'May it?' } }, over);
  expect(readBeforeTheButton(rests, BASIS)).toBe(true);
  expect(rests.querySelector('[data-item-pane="item:more"]')).toBeNull();
});
