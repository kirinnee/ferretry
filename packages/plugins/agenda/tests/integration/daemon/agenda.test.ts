import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2, type AsksApiV2, type AskRef } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, sampleRaise } from '@ferretry/core-asks/contract/v2/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock, owner, type TestCaller, testHost } from '@ferretry/kernel/testing';
import { as, gateLikeAdmission } from '../../support/gate.ts';
import { type AgendaApi, AgendaPort } from '../../../contract/index.ts';
import { agendaConformance } from '../../../contract/testing/index.ts';
import type { AccessBuzzApi } from '../../../contract/others.ts';
import agenda from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { raiseAsk } from '../../unit/daemon/support.ts';

const SEEN_BODY = { sessionId: 'f1', agendaId: 'A1' };
const ANSWER_ID = `an_${'0'.repeat(24)}`;
const fleetUse = { kind: 'device', holder: 'dev_a', capabilities: ['fleet.use'] } as const;
const noFleet = { kind: 'device', holder: 'dev_a', capabilities: ['pairing.use'] } as const;

function access() {
  const buzzed: Array<Parameters<AccessBuzzApi['buzz']>[0]> = [];
  const cleared: Array<{ tags: readonly string[]; except: string | undefined }> = [];
  const api: AccessBuzzApi = {
    buzz: async message => {
      buzzed.push(message);
      return 1;
    },
    clear: async (tags, except) => {
      cleared.push({ tags, except });
      return 1;
    },
  };
  return { api, buzzed, cleared };
}

/** One ask a ferret raised about a task (a card's gate): the kind whose buzz is Access's. */
const raiseCard = async (store: StubAsksV2Store, ferret: string, key: string, title: string): Promise<AskRef> =>
  await store
    .view(ferret)
    .raise(
      { kind: 'task', title, why: 'a card asks', about: { kind: 'task', ref: 'F1' }, from: ferret, raisedBy: 'daemon' },
      { requestId: `raise:${key}` as never, raiseKey: `test:${key}` },
    );

/** One ask on the machine's own agenda (about the machine, no ferret), raised by the daemon. */
const raiseNotice = async (store: StubAsksV2Store, n: number, title: string): Promise<AskRef> =>
  await store
    .view('daemon')
    .raise(sampleRaise(n, { kind: 'notice', title }), { requestId: `machine:${String(n)}` as never });

/** The owner's own act on an ask, as Agenda's transport would send it. */
const asOwner = (n: string) => ({ requestId: `owner:${n}` as never, by: 'host' });

async function world(
  options: {
    access?: ReturnType<typeof access> | 'off';
    conversation?: ReturnType<typeof fakeConversation>;
    clock?: ReturnType<typeof fixedClock>;
  } = {},
) {
  const store = new StubAsksV2Store();
  // Agenda's own view of the machine, whose reads a case may swap (a board that cannot be read).
  const agendaView = store.view('agenda');
  const overrides: { find?: AsksApiV2['find']; show?: AsksApiV2['show'] } = {};
  const asks: AsksApiV2 = new Proxy(agendaView, {
    get: (target, property) => {
      if (property === 'find' && overrides.find !== undefined) return overrides.find;
      if (property === 'show' && overrides.show !== undefined) return overrides.show;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
  ferrets.add({ id: ferretId('f2') });
  ferrets.add({ id: ferretId('h1'), parent: ferretId('f1') });
  // The daemon half is kept so a test can hand it a hook the test host has no offerer for (`turn.ended` is Conversation's).
  const built: { half?: ReturnType<NonNullable<typeof agenda.build>> } = {};
  const implementation = {
    ...agenda,
    build: (ctx: Parameters<NonNullable<typeof agenda.build>>[0]) => {
      built.half = agenda.build?.(ctx);
      return built.half as NonNullable<typeof built.half>;
    },
  } as typeof agenda;
  const acc = options.access === 'off' ? undefined : (options.access ?? access());
  const host = await testHost({
    plugins: [implementation],
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    gate: gateLikeAdmission(),
    fakes: { asks, ferrets },
    uses: {
      ...(acc === undefined ? {} : { access: acc.api }),
      ...(options.conversation === undefined ? {} : { conversation: options.conversation }),
    },
  });
  /** A ferret's round ended: the hook's taker run, and what it started given the turns to finish. */
  const turnEnded = async (payload: unknown): Promise<void> => {
    built.half?.hooks?.['turn.ended']?.(payload as never);
    for (let i = 0; i < 20; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    // The check waits for the transcript to settle (2 s on the driven clock) before it reads.
    await host.clock.advance(2000);
    for (let i = 0; i < 20; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };
  /** Logins' reminder slot, as Logins calls it: the hook Agenda hands the kernel under `logins.request-reminders:agenda`. */
  const remind = async (reminder: unknown): Promise<unknown> =>
    await (built.half?.hooks as Record<string, { remind(value: unknown): Promise<unknown> }> | undefined)?.[
      'logins.request-reminders:agenda'
    ]?.remind(reminder);
  return { host, store, asks, overrides, ferrets, acc, turnEnded, remind };
}

describe('POST /v1/push/seen', () => {
  async function buzzedCard() {
    const w = await world();
    const ref = await raiseCard(w.store, 'f1', 'e1', 'Badge colour is at Released');
    await w.host.settle();
    return { ...w, ref };
  }

  test('G167 skips the device that opened it, read from its credential and never the body, and answers only the tags', async () => {
    const { host, acc } = await buzzedCard();
    // The card's ask buzz is Access's now, so Agenda sends none; the seen route still names that ask's line to take down.
    expect(acc?.buzzed).toEqual([]);
    const response = await host.request('POST', '/v1/push/seen', { body: SEEN_BODY, ...as(fleetUse) });
    expect(response.status).toBe(200);
    expect(response.json()).toEqual({ cleared: true, tags: ['agenda-f1:A1'] });
    expect(acc?.cleared).toEqual([{ tags: ['agenda-f1:A1'], except: 'dev_a' }]);
    // The body carries no item words, no endpoint: only the tags come back.
    expect(response.body).not.toContain('Badge');
  });

  test('G167 skips no device for the owner at the machine, and says when nothing was still up', async () => {
    const w = await world();
    await raiseAsk(w.store, 'f1', 'e1');
    const response = await w.host.request('POST', '/v1/push/seen', { body: SEEN_BODY, ...as(owner()) });
    expect(response.status).toBe(200);
    expect(response.json()).toEqual({ cleared: false, tags: [] });
    expect(w.acc?.cleared).toEqual([]);
  });

  test('answers 404 for an ask that is not on that board', async () => {
    const { host } = await world();
    const response = await host.request('POST', '/v1/push/seen', { body: SEEN_BODY, ...as(fleetUse) });
    expect(response.status).toBe(404);
    expect(response.json<{ code: string }>().code).toBe('push_not_found');
  });

  test('an item the program raised about a ferret is seen on that ferret’s board and on no other', async () => {
    const { host, store, acc, overrides } = await world();
    const board = store.view('board');
    await board.raise(sampleRaise(1, { about: { kind: 'ferret', ref: 'f1' } }), { requestId: 'raise:plan' as never });
    // The stub raises the short kinds alone; the yes to a plan is an item.
    overrides.show = async id => {
      const ask = await board.show(id);
      return ask && { ...ask, type: 'agenda' };
    };
    const seen = async (sessionId: string) =>
      await host.request('POST', '/v1/push/seen', { body: { ...SEEN_BODY, sessionId }, ...as(fleetUse) });
    expect((await seen('f2')).status).toBe(404);
    const response = await seen('f1');
    expect(response.status).toBe(200);
    // Its line names no ferret: it is the same one from before it had its ferret.
    expect(response.json<{ tags: string[] }>().tags).toEqual(['agenda-:A1']);
    expect(acc?.cleared).toHaveLength(1);
    // One that only wants a Got it made no buzz, so there is no line to take down.
    overrides.show = async id => {
      const ask = await board.show(id);
      return ask && { ...ask, type: 'agenda', gotIt: 'first' };
    };
    expect((await seen('f1')).json<{ tags: string[] }>().tags).toEqual([]);
    expect(acc?.cleared).toHaveLength(1);
    // Unless it was raised to ring, as the Board's notice about a plan nobody showed: then its line comes down.
    overrides.show = async id => {
      const ask = await board.show(id);
      return ask && { ...ask, type: 'agenda', gotIt: 'first', urgency: 2 };
    };
    expect((await seen('f1')).json<{ tags: string[] }>().tags).toEqual(['agenda-:A1']);
    expect(acc?.cleared).toHaveLength(2);
    // A Request weighs as much and did not ring by its weight.
    overrides.show = async id => {
      const ask = await board.show(id);
      return ask && { ...ask, type: 'agenda', gotIt: 'first', urgency: 3, request: 'own' };
    };
    expect((await seen('f1')).json<{ tags: string[] }>().tags).toEqual([]);
    expect(acc?.cleared).toHaveLength(2);
  });

  test('G167 refuses a body that names more than the ask, before anything is cleared', async () => {
    const { host, acc } = await buzzedCard();
    for (const body of [
      { ...SEEN_BODY, exceptDevice: 'dev_b' },
      { sessionId: 'f1', agendaId: 'not-an-id' },
    ])
      expect((await host.request('POST', '/v1/push/seen', { body, ...as(fleetUse) })).status).toBe(400);
    expect(acc?.cleared).toEqual([]);
  });

  test('G167 is fleet.use for a person: a device narrowed off the fleet is refused, and a ferret is refused', async () => {
    const route = manifest.actions.routes.find(candidate => candidate.key === 'POST /v1/push/seen');
    expect(route?.capability).toMatchObject({ axis: 'use' });
    expect(String(route?.capability?.capability)).toBe('fleet');
    expect(route?.caller).toBe('person');
    const { host } = await buzzedCard();
    expect((await host.request('POST', '/v1/push/seen', { body: SEEN_BODY, ...as(noFleet) })).status).toBe(403);
    expect(
      (await host.request('POST', '/v1/push/seen', { body: SEEN_BODY, ...as({ kind: 'ferret', id: 'f1' }) })).status,
    ).toBe(403);
  });

  test('records the ask as seen even when Access cannot take other devices’ lines down', async () => {
    const w = await world({ access: 'off' });
    await raiseAsk(w.store, 'f1', 'e1');
    const response = await w.host.request('POST', '/v1/push/seen', { body: SEEN_BODY, ...as(owner()) });
    expect(response.status).toBe(200);
    const stored = JSON.parse(w.host.state('agenda').files.get('seen.json') ?? '{}') as {
      seen: Record<string, Record<string, string>>;
    };
    expect(stored.seen.f1?.A1).toBeDefined();
  });
});

describe('buzzes', () => {
  test('a renewal reminder delivers one generic Request push through Access and opens that Request', async () => {
    const { host, acc } = await world();
    const port = host.provided(AgendaPort);
    const message = { title: 'private login name', body: 'private timing', request: 'A42' };
    await port.buzz('renewal:A42', 'deadline', message);
    await port.buzz('renewal:A42', 'deadline', message);
    expect(acc?.buzzed).toHaveLength(1);
    expect(acc?.buzzed[0]).toMatchObject({
      title: 'A ferret needs your approval',
      body: 'Tap to open it in Ferretry.',
      kind: 'request',
      url: '/agenda?ask=A42',
    });
  });

  test('Logins’ reminder slot sends one generic Request push per key, answers whether it sent, with the generic words only', async () => {
    const { acc, remind } = await world();
    expect(await remind({ key: 'signin:renewals:A42', request: 'A42' })).toBe(true);
    expect(await remind({ key: 'signin:renewals:A42', request: 'A42' })).toBe(false);
    expect(acc?.buzzed).toHaveLength(1);
    expect(acc?.buzzed[0]).toMatchObject({
      title: 'A ferret needs your approval',
      body: 'Tap to open it in Ferretry.',
      kind: 'request',
      url: '/agenda?ask=A42',
    });
  });

  test('Logins’ reminder slot refuses what is not a key and a Request reference, sending nothing', async () => {
    const { acc, remind } = await world();
    for (const bad of [
      null,
      {},
      { key: 'k' },
      { key: 'k', request: 'A42', title: 'private login name' },
      { key: '', request: 'A42' },
    ])
      await expect(remind(bad)).rejects.toThrow();
    await expect(remind({ key: 'k', request: 'not a request' })).rejects.toThrow();
    expect(acc?.buzzed).toEqual([]);
  });

  test('Agenda sends no buzz for a card’s ask, however often its answer is announced: that buzz is Access’s, so the phone hears it once', async () => {
    const { host, store, acc } = await world();
    const ref = await raiseCard(store, 'f1', 'e1', 'Badge colour');
    for (let i = 0; i < 3; i++) host.emit(AskAnsweredV2, { ask: ref, answerId: ANSWER_ID as never, raiser: 'board' });
    await host.settle();
    expect(acc?.buzzed).toEqual([]);
    expect(host.published.filter(each => each.event === 'agenda.buzzed')).toHaveLength(0);
  });

  test('an ordinary ask does not buzz when raised; a closed one never does', async () => {
    const { host, store, acc } = await world();
    const plain = await raiseAsk(store, 'f1', 'e1');
    await host.settle();
    await store.view('agenda').close(plain, { reason: 'dismissed' }, asOwner('close'));
    await host.settle();
    expect(acc?.buzzed).toEqual([]);
  });

  test('the port buzzes once per key and kind, for a moment another plugin names', async () => {
    const { host, acc } = await world();
    const port = host.provided(AgendaPort);
    expect(await port.buzz('deadline:f1:A2', 'deadline', { title: 'Due soon', body: 'Needed in 25 min' })).toBe(true);
    expect(await port.buzz('deadline:f1:A2', 'deadline', { title: 'Due soon', body: 'Needed in 25 min' })).toBe(false);
    expect(acc?.buzzed).toHaveLength(1);
    expect(host.state('agenda').files.get('buzzes.jsonl')).toContain('deadline:f1:A2');
  });
});

describe('the roll-up and clearing', () => {
  test('lists every ferret’s open asks in ferret order, paged without splitting a ferret', async () => {
    const { host, store } = await world();
    await raiseAsk(store, 'f2', 'e1');
    await raiseAsk(store, 'f1', 'e2');
    await raiseAsk(store, 'f1', 'e3');
    const all = await host.request('GET', '/v1/agenda/open', { ...as(owner()) });
    expect(
      all
        .json<{ sessions: Array<{ sessionId: string; items: unknown[] }> }>()
        .sessions.map(f => [f.sessionId, f.items.length]),
    ).toEqual([
      ['f1', 2],
      ['f2', 1],
    ]);
    const first = await host.request('GET', '/v1/agenda/open', { query: { limit: '1' }, ...as(owner()) });
    expect(first.json<{ sessions: unknown[]; next?: string }>()).toMatchObject({ next: 'f1' });
    const rest = await host.request('GET', '/v1/agenda/open', { query: { after: 'f1' }, ...as(owner()) });
    expect(rest.json<{ sessions: Array<{ sessionId: string }> }>().sessions.map(f => f.sessionId)).toEqual(['f2']);
    expect((await host.request('GET', '/v1/agenda/open', { query: { limit: '0' }, ...as(owner()) })).status).toBe(400);
  });

  test('clear-agents counts on a dry run, dismisses on a clear, reaches an auto ferret whatever its role, never an interactive one or a card’s ask, and refuses a ferret', async () => {
    const { host, store, asks, ferrets } = await world();
    // v4's rule is the ferret's mode, not its lineage: an autonomous lead is an agent ferret, a helper with no mode is not.
    ferrets.add({ id: ferretId('w1'), mode: 'auto' });
    ferrets.add({ id: ferretId('w2'), mode: 'auto', parent: ferretId('f1') });
    ferrets.add({ id: ferretId('w3'), mode: 'interactive' });
    await raiseAsk(store, 'w1', 'e1');
    await raiseAsk(store, 'w1', 'e2');
    await raiseCard(store, 'w1', 'e3', 'A card’s ask');
    await raiseAsk(store, 'w2', 'e4');
    await raiseAsk(store, 'w3', 'e5');
    await raiseAsk(store, 'h1', 'e6');
    await raiseAsk(store, 'f1', 'e7');
    const open = async (ferret: string) => (await asks.find({ in: `ferret:${ferret}`, state: ['open'] })).rows;
    const dry = await host.request('POST', '/v1/agenda/clear-agents', { body: { dryRun: true }, ...as(owner()) });
    expect(dry.json()).toEqual({ cleared: 3, ferrets: 2 });
    expect(await open('w1')).toHaveLength(3);
    const done = await host.request('POST', '/v1/agenda/clear-agents', { body: {}, ...as(owner()) });
    expect(done.json()).toEqual({ cleared: 3, ferrets: 2 });
    expect((await open('w1')).map(row => row.about.kind)).toEqual(['task']);
    expect(await open('w2')).toHaveLength(0);
    for (const kept of ['w3', 'h1', 'f1']) expect(await open(kept)).toHaveLength(1);
    expect(
      (await host.request('POST', '/v1/agenda/clear-agents', { body: {}, ...as({ kind: 'ferret', id: 'f1' }) })).status,
    ).toBe(403);
  });

  test('clear-agents for one ferret closes that ferret’s items whatever its mode, and only for the owner', async () => {
    const { host, store, asks } = await world();
    await raiseAsk(store, 'f1', 'e1');
    await raiseAsk(store, 'f1', 'e2');
    await raiseCard(store, 'f1', 'e3', 'A card’s ask');
    await raiseAsk(store, 'h1', 'e4');
    const send = async (body: unknown, by: ReturnType<typeof as>) =>
      await host.request('POST', '/v1/agenda/clear-agents', { body, ...by });
    expect((await send({ ferret: 'f1', dryRun: true }, as(owner()))).json()).toEqual({ cleared: 2, ferrets: 1 });
    expect((await send({ ferret: 'f1' }, as({ kind: 'ferret', id: 'f1' }))).status).toBe(403);
    expect((await send({ ferret: 'f1' }, as(owner()))).json()).toEqual({ cleared: 2, ferrets: 1 });
    const open = async (ferret: string) => (await asks.find({ in: `ferret:${ferret}`, state: ['open'] })).rows;
    expect((await open('f1')).map(row => row.about.kind)).toEqual(['task']);
    expect(await open('h1')).toHaveLength(1);
  });
});

describe('agenda mode', () => {
  test('G43 a ferret switches only its own mode (a lead also its helpers’); the owner switches any', async () => {
    const { host } = await world();
    const patch = (id: string, caller: TestCaller) =>
      host.request('PATCH', `/v1/ferrets/${id}/agenda-mode`, { body: { enabled: true }, ...as(caller) });
    expect((await patch('f1', { kind: 'ferret', id: 'f1' })).status).toBe(200);
    expect((await patch('h1', { kind: 'ferret', id: 'f1' })).status).toBe(200);
    expect((await patch('f2', { kind: 'ferret', id: 'f1' })).status).toBe(403);
    expect((await patch('f1', { kind: 'ferret', id: 'h1' })).status).toBe(403);
    expect((await patch('f2', owner())).status).toBe(200);
    expect(
      (await host.request('GET', '/v1/ferrets/f2/agenda-mode', { ...as({ kind: 'ferret', id: 'f1' }) })).status,
    ).toBe(403);
  });

  test('reads on for a ferret that recorded nothing (the machine default), says a running ferret needs a restart, and refuses an unknown ferret', async () => {
    const { host } = await world();
    expect((await host.request('GET', '/v1/ferrets/f1/agenda-mode', { ...as(owner()) })).json()).toEqual({
      enabled: true,
      restartRequired: false,
      note: 'Agenda mode is on.',
    });
    const switched = await host.request('PATCH', '/v1/ferrets/f1/agenda-mode', {
      body: { enabled: false },
      ...as(owner()),
    });
    expect(switched.json()).toMatchObject({ ferret: 'f1', enabled: false, restartRequired: true });
    expect(
      (await host.request('GET', '/v1/ferrets/f1/agenda-mode', { ...as(owner()) })).json<{ enabled: boolean }>()
        .enabled,
    ).toBe(false);
    expect(host.published.some(each => each.event === 'agenda.mode-changed')).toBe(true);
    expect((await host.request('GET', '/v1/ferrets/ghost/agenda-mode', { ...as(owner()) })).status).toBe(404);
    expect(
      (await host.request('PATCH', '/v1/ferrets/f1/agenda-mode', { body: { enabled: 'yes' }, ...as(owner()) })).status,
    ).toBe(400);
  });
});

test('H1: a machine notice is listed however many other open asks the machine holds (400 newer ones)', async () => {
  const { host, store } = await world();
  await raiseNotice(store, 1, 'Disk is full');
  for (let n = 0; n < 400; n += 1) await raiseAsk(store, `f${String(n % 25)}`, `bulk${String(n)}`);
  const listed = await host.request('GET', '/v1/machine/agenda', { ...as(owner()) });
  expect(listed.json<{ items: Array<{ subject: string }> }>().items.map(item => item.subject)).toEqual([
    'Disk is full',
  ]);
});

describe('the daemon agenda', () => {
  test('lists open and resolved notices, reads one, and lets the owner dismiss or resolve; snooze is refused in words', async () => {
    const { host, store } = await world();
    /** The owner at the host, as a client calls: with the request id its answer carries. */
    const ownerWithId = (id: string) => ({ headers: { ...as(owner()).headers, 'x-fy-request-id': id } });
    const a = await raiseNotice(store, 1, 'Disk almost full');
    await raiseNotice(store, 2, 'Update ready');
    // An ask about a ferret is the roll-up's, never the machine agenda's.
    await raiseAsk(store, 'f1', 'e1');
    const listed = await host.request('GET', '/v1/machine/agenda', { ...as(owner()) });
    expect(listed.json<{ items: unknown[]; resolved: unknown[] }>()).toMatchObject({ items: [{}, {}], resolved: [] });
    expect((await host.request('GET', `/v1/machine/agenda/${a}`, { ...as(owner()) })).json()).toMatchObject({
      subject: 'Disk almost full',
    });
    expect((await host.request('GET', '/v1/machine/agenda/A99', { ...as(owner()) })).status).toBe(404);
    const dismissed = await host.request('POST', '/v1/machine/agenda', {
      body: { action: 'dismiss', id: a },
      ...ownerWithId('dismiss-1'),
    });
    expect(dismissed.json<{ items: unknown[]; resolved: unknown[] }>()).toMatchObject({ items: [{}], resolved: [{}] });
    expect(
      (
        await host.request('POST', '/v1/machine/agenda', {
          body: { action: 'dismiss', id: 'nope' },
          ...ownerWithId('dismiss-2'),
        })
      ).status,
    ).toBe(400);
    // An answer with no request id is refused before anything is read or applied.
    expect(
      (
        await host.request('POST', '/v1/machine/agenda', { body: { action: 'dismiss', id: 'A2' }, ...as(owner()) })
      ).json<{ code: string }>().code,
    ).toBe('missing_request_id');
    expect((await host.request('GET', '/v1/machine/agenda', { ...as({ kind: 'ferret', id: 'f1' }) })).status).toBe(403);
  });
});

/** The real half behind the synchronous `make` the conformance suite wants: each call waits for the host. */
function lazyAgenda(): AgendaApi {
  const ready = world().then(w => w.host.provided(AgendaPort));
  return {
    open: async query => (await ready).open(query),
    daemonAgenda: async () => (await ready).daemonAgenda(),
    mode: async ferret => (await ready).mode(ferret),
    setMode: async (ferret, enabled) => (await ready).setMode(ferret, enabled),
    clearAgents: async options => (await ready).clearAgents(options),
    buzz: async (key, kind, message) => (await ready).buzz(key, kind, message),
  };
}

agendaConformance('daemon half', lazyAgenda);

describe('the turn-end check', () => {
  const ASKING = [
    { kind: 'message', role: 'user', text: 'ship it' },
    { kind: 'message', role: 'assistant', text: 'Shipped.\n\n## Waiting on you\n- Approve the release\n' },
  ] as never;
  const ended = (ferret: string, outcome: 'completed' | 'interrupted' | 'failed' = 'completed') => ({
    ferret: ferretId(ferret),
    turn: 't1',
    outcome,
    endedAt: '2026-11-15T00:00:00.000Z' as never,
  });
  async function checked() {
    const conversation = fakeConversation();
    for (const ferret of ['f1', 'f2', 'h1']) conversation.setEvents(ferretId(ferret), ASKING);
    return { ...(await world({ conversation })), conversation };
  }
  const sentTo = async (conversation: ReturnType<typeof fakeConversation>, ferret: string) =>
    (await conversation.sends(ferretId(ferret))).sends;

  test('a ferret whose finished reply asks the owner for something it did not raise gets ONE nudge, as the daemon’s own words', async () => {
    const { turnEnded, conversation } = await checked();
    await turnEnded(ended('f1'));
    await turnEnded(ended('f1'));
    const sends = await sentTo(conversation, 'f1');
    expect(sends.map(send => [send.sendId.replace(/-[0-9a-f]{16}-/u, '-DIGEST-'), send.senderKind])).toEqual([
      ['attention-nudge-f1-DIGEST-0', 'daemon'],
    ]);
    expect(sends[0]?.message).toContain('[attention check]');
    expect(sends[0]?.message).toContain('- Approve the release');
  });

  test('a ferret is nudged once until another sender reaches it, then it may be nudged again', async () => {
    let at = '2026-11-06T09:00:00.000Z';
    const conversation = fakeConversation({ now: () => at as never });
    conversation.setEvents(ferretId('f1'), ASKING);
    const { turnEnded } = await world({ conversation });
    await turnEnded(ended('f1'));
    await turnEnded({ ...ended('f1'), turn: 't2' });
    expect(await sentTo(conversation, 'f1')).toHaveLength(1);
    at = '2026-11-06T10:00:00.000Z';
    await conversation.send(ferretId('f1'), { kind: 'owner' }, { message: 'go ahead', sendId: 'owner-1' });
    await turnEnded({ ...ended('f1'), turn: 't3' });
    expect((await sentTo(conversation, 'f1')).map(send => send.senderKind)).toEqual(['daemon', 'human', 'daemon']);
  });

  test('an interrupted or failed round, a helper and a stopped ferret are not nudged', async () => {
    const { turnEnded, conversation, ferrets } = await checked();
    ferrets.add({ id: ferretId('f2'), state: 'stopped' });
    await turnEnded(ended('f1', 'interrupted'));
    await turnEnded(ended('f1', 'failed'));
    await turnEnded(ended('h1'));
    await turnEnded(ended('f2'));
    for (const ferret of ['f1', 'f2', 'h1']) expect(await sentTo(conversation, ferret)).toEqual([]);
  });

  test('says nothing, and breaks nothing, when Conversation is off', async () => {
    const { turnEnded } = await world();
    await turnEnded(ended('f1'));
  });

  describe('an answer that stands only in the chat', () => {
    const QUESTION = 'why is the first page slow today?';
    const ANSWER = 'It is slow because the cache is cold. Warm it first, then retry.';
    /** A turn that the message opened, answered in chat only. */
    const answered = (conversation: ReturnType<typeof fakeConversation>, ferret: string, opener: string) =>
      conversation.setEvents(ferretId(ferret), [
        { kind: 'message', role: 'user', text: opener },
        { kind: 'message', role: 'assistant', text: ANSWER },
      ] as never);

    test('a message of the owner reaches the ledger as a human send, so the answer is nudged once', async () => {
      // The owner wrote before the check ran, so the cap is not lifted by it.
      const conversation = fakeConversation({ now: () => '2026-11-06T08:00:00.000Z' as never });
      await conversation.send(ferretId('f1'), { kind: 'owner' }, { message: QUESTION, sendId: 'owner-q' });
      answered(conversation, 'f1', QUESTION);
      const { turnEnded } = await world({ conversation });
      expect((await sentTo(conversation, 'f1')).map(send => send.senderKind)).toEqual(['human']);
      await turnEnded(ended('f1'));
      await turnEnded({ ...ended('f1'), turn: 't2' });
      const sends = await sentTo(conversation, 'f1');
      expect(sends.map(send => send.senderKind)).toEqual(['human', 'daemon']);
      expect(sends[1]?.message).toContain('[attention check]');
      expect(sends[1]?.message).toContain('stands only in this chat');
    });

    test('the same words from a ferret arrive as an agent send and are not nudged', async () => {
      const conversation = fakeConversation();
      await conversation.send(ferretId('f1'), { kind: 'ferret', ferret: ferretId('f2') }, { message: QUESTION });
      answered(conversation, 'f1', QUESTION);
      const { turnEnded } = await world({ conversation });
      expect((await sentTo(conversation, 'f1')).map(send => send.senderKind)).toEqual(['agent']);
      await turnEnded(ended('f1'));
      expect((await sentTo(conversation, 'f1')).map(send => send.senderKind)).toEqual(['agent']);
    });

    test('a notice sent in the owner’s name (the board’s) is not the owner asking', async () => {
      const conversation = fakeConversation();
      const notice = '&F12 PR #3 CI is red, please look.';
      await conversation.send(ferretId('f1'), { kind: 'owner' }, { message: notice, sendId: 'board-1' });
      answered(conversation, 'f1', notice);
      const { turnEnded } = await world({ conversation });
      await turnEnded(ended('f1'));
      expect((await sentTo(conversation, 'f1')).map(send => send.senderKind)).toEqual(['human']);
    });
  });
});

describe('the rest nudge job', () => {
  /** An hour after the asks below were raised: past the 30 minutes a resting item waits before its first nudge. */
  const LATER = '2026-12-08T13:00:00.000Z';
  /** A ferret's ask the owner replied to: it rests on its ferret ("needs info"). */
  async function rest(store: StubAsksV2Store, ferret: string, key = 'e1'): Promise<AskRef> {
    const ref = await raiseAsk(store, ferret, key);
    await store.view('agenda').answer(ref, { effect: 'needs-info' }, asOwner(`rest:${ferret}:${key}`));
    return ref;
  }
  async function silent(ferrets: readonly string[] = ['f1']) {
    const conversation = fakeConversation();
    const w = await world({ conversation, clock: fixedClock(LATER) });
    const seen: Record<string, Record<string, unknown>> = {};
    for (const ferret of ferrets) {
      const ref = await rest(w.store, ferret);
      // This daemon first saw the item resting an hour ago (the rest's clock; a row has none of its own).
      seen[ferret] = {
        [ref]: { since: '2026-12-08T12:00:00.000Z', nudges: 0, at: '2026-12-08T12:00:00.000Z', sendId: 'seen' },
      };
    }
    w.host.state('agenda').files.set('rest-nudges.json', JSON.stringify({ format: 1, ferrets: seen }));
    return { ...w, conversation };
  }
  const sentTo = async (conversation: ReturnType<typeof fakeConversation>, ferret: string) =>
    (await conversation.sends(ferretId(ferret))).sends;

  test('is a job; a ferret silent on an item the owner replied to is nudged once as the daemon’s own words, then waits for the backoff', async () => {
    const { host, conversation } = await silent();
    expect(host.jobIds()).toContain('rest-nudge');

    await host.runJob('rest-nudge');
    await host.runJob('rest-nudge');

    const sends = await sentTo(conversation, 'f1');
    expect(sends.map(send => [send.sendId.startsWith('agenda-rest-nudge-f1-A1.'), send.senderKind])).toEqual([
      [true, 'daemon'],
    ]);
    expect(sends[0]?.message).toContain('[attention check] The owner replied on ^A1 «Do e1»');
  });

  test('never reaches a stopped ferret, and says nothing, and breaks nothing, when Conversation is off', async () => {
    const { host, conversation, ferrets } = await silent(['f1', 'f2']);
    ferrets.add({ id: ferretId('f2'), state: 'stopped' });

    await host.runJob('rest-nudge');

    expect(await sentTo(conversation, 'f1')).toHaveLength(1);
    expect(await sentTo(conversation, 'f2')).toEqual([]);

    const off = await world({ clock: fixedClock(LATER) });
    await rest(off.store, 'f1');
    await off.host.runJob('rest-nudge');
  });

  test('an ask still waiting on the owner, and a notice, are not nudged: no ferret rests on them', async () => {
    const conversation = fakeConversation();
    const { host, store } = await world({ conversation, clock: fixedClock(LATER) });
    await raiseAsk(store, 'f1', 'e1');
    await raiseNotice(store, 1, 'Disk almost full');

    await host.runJob('rest-nudge');

    expect(await sentTo(conversation, 'f1')).toEqual([]);
  });

  test('boards that cannot be read fail the sweep, which the kernel reports and retries', async () => {
    const { host, overrides } = await silent();
    overrides.find = async () => {
      throw new Error('the board is damaged');
    };

    await expect(host.runJob('rest-nudge')).rejects.toThrow('the board is damaged');
  });

  describe('forgetting counters', () => {
    const counter = { since: '2020-01-01T00:00:00.000Z', nudges: 2, at: '2020-01-01T01:00:00.000Z', sendId: 's1' };
    const stored = (host: { state(name: string): { files: Map<string, string> } }) =>
      JSON.parse(host.state('agenda').files.get('rest-nudges.json') ?? '{"ferrets":{}}').ferrets as Record<
        string,
        Record<string, unknown>
      >;

    test('closing the last nudged item drops its record on the next sweep, with no ferret nudged', async () => {
      const { host, store, conversation } = await silent();
      await host.runJob('rest-nudge');
      expect(Object.keys(stored(host))).toEqual(['f1']);

      await store.view('agenda').close('A1' as never, { reason: 'dismissed' }, asOwner('close-rest'));
      await host.runJob('rest-nudge');

      expect(stored(host)).toEqual({});
      expect(await sentTo(conversation, 'f1')).toHaveLength(1);
    });

    test('a ferret that is gone, and one with no open ask, lose their records', async () => {
      const { host } = await world({ clock: fixedClock(LATER) });
      host
        .state('agenda')
        .files.set(
          'rest-nudges.json',
          JSON.stringify({ format: 1, ferrets: { f1: { A1: counter }, f9: { A1: counter } } }),
        );

      // No ask is open: f1 is on the roster but was read as empty, and f9 is gone, so neither counter can count.
      await host.runJob('rest-nudge');

      expect(stored(host)).toEqual({});
    });

    test('an unchanged file is not rewritten by a sweep', async () => {
      const { host, store } = await silent();
      const [row] = (await store.view('agenda').find({ in: 'ferret:f1', state: ['open'] })).rows;
      const text = JSON.stringify({
        format: 1,
        // The rest this record is for began when the ask did; it was nudged just now, so nothing is due.
        ferrets: {
          f1: { A1: { ...counter, since: row?.at, at: new Date(host.clock.now()).toISOString(), sendId: 'planted' } },
        },
      });
      host.state('agenda').files.set('rest-nudges.json', text);

      await host.runJob('rest-nudge');

      expect(host.state('agenda').files.get('rest-nudges.json')).toBe(text);
    });
  });
});

describe('asks.v2.answered', () => {
  const seenAt = (host: { state(name: string): { files: Map<string, string> } }) =>
    (
      JSON.parse(host.state('agenda').files.get('seen.json') ?? '{}') as {
        seen?: Record<string, Record<string, string>>;
      }
    ).seen?.f1?.A1;

  test('the same answer delivered twice marks the ask seen once', async () => {
    const { host, store } = await world();
    const ref = await raiseAsk(store, 'f1', 'e1');
    const answered = { ask: ref, answerId: ANSWER_ID as never, raiser: 'agenda' };

    host.emit(AskAnsweredV2, answered);
    await host.settle();
    const first = seenAt(host);
    expect(first).toBeDefined();

    // The wake-up is at-least-once: the second delivery, a moment later, must change nothing the first wrote.
    await host.clock.advance(60_000);
    host.emit(AskAnsweredV2, answered);
    await host.settle();
    expect(seenAt(host)).toBe(first);
  });

  test('an answer for an ask that is gone marks nothing', async () => {
    const { host } = await world();
    host.emit(AskAnsweredV2, { ask: 'A99' as never, answerId: ANSWER_ID as never, raiser: 'agenda' });
    await host.settle();
    expect(host.state('agenda').files.get('seen.json')).toBeUndefined();
  });
});
