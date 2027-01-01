import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  AskForbiddenError,
  AskNotFoundError,
  type AsksApiV2,
  ITEM_JOIN_ROUTE_KEYS,
  type OwnerAction,
  type RequestMeta,
} from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, sampleRaise } from '@ferretry/core-asks/contract/v2/testing';
import { deviceStanding, ownerStanding, ferretStanding, wardenStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError, type CallStanding, type FerretId, type RouteHandler } from '@ferretry/kernel/contract';
import { owner, testArrival } from '@ferretry/kernel/testing';
import {
  AGENDA_SUMMARY_OMITS,
  AgendaOpenPageSchema,
  DaemonAgendaSchema,
  DAEMON_AGENDA_ID,
} from '../../../contract/index.ts';
import { AgendaRollup } from '../../../daemon/lib/rollup.ts';
import { MachineAgendaView } from '../../../daemon/lib/machine-agenda.ts';
import { agendaRoutes, type AgendaRouteParts } from '../../../daemon/routes.ts';
import manifest from '../../../manifest.ts';
import { raiseAsk } from './support.ts';

test('Agenda’s app half is bound: no half of it is pending, and what is still open is named by GAP', async () => {
  const ledger = new URL('../../../ports-pending/', import.meta.url);
  expect(existsSync(new URL('halves/', ledger))).toBe(false);
  expect(existsSync(new URL('app-ports/', ledger))).toBe(false);
  const open = JSON.stringify(
    readdirSync(ledger)
      .filter(name => name.endsWith('.txt'))
      .map(name => readFileSync(new URL(name, ledger), 'utf8')),
  );
  expect(open).not.toContain('GAP(agenda-channel-header)');
  // The composer is Conversation's panel now (lead decision Q9), so agenda-composer is closed; the nav GAP is still open.
  expect(open).not.toContain('GAP(agenda-composer)');
  // The nav parts are provided now (navBadges.agenda, navPanels['needs-you']), so the nav GAP is closed.
  expect(open).not.toContain('GAP(agenda-nav)');
});

const AT = '2026-11-07T12:00:00.000Z';
const UNTIL = '2030-01-01T00:00:00.000Z';
let requests = 0;

/** One ask on the machine's own agenda (about the machine itself, no ferret), raised by the daemon. */
const raiseMachine = async (store: StubAsksV2Store, title: string) => {
  requests += 1;
  return await store
    .view('daemon')
    .raise(sampleRaise(requests, { kind: 'notice', title }), { requestId: `machine:${String(requests)}` as never });
};

/** What the routes read and apply through: the agenda's own view, or a view whose reads and owner actions a case swaps. */
function routes(asks: Pick<AsksApiV2, 'find' | 'show' | 'ownerAction'>) {
  return agendaRoutes({
    rollup: new AgendaRollup(asks),
    machine: new MachineAgendaView(asks, () => AT),
  } as AgendaRouteParts);
}

/** The agenda's view of a machine, with every owner action it is asked to apply recorded (and, unless refused, applied). */
function recording(store: StubAsksV2Store, apply: 'through' | 'never' = 'never') {
  const agenda = store.view('agenda');
  const applied: Array<{ action: OwnerAction; meta: RequestMeta }> = [];
  const asks: Pick<AsksApiV2, 'find' | 'show' | 'ownerAction'> = {
    find: query => agenda.find(query),
    show: ref => agenda.show(ref),
    ownerAction: async (action, meta) => {
      applied.push({ action, meta });
      return apply === 'through' ? await agenda.ownerAction(action, meta) : ((await agenda.show(action.ask)) as never);
    },
  };
  return { asks, applied };
}

/** An ask view whose every read and write must not happen: a refused caller never reaches it. */
const untouched: Pick<AsksApiV2, 'find' | 'show' | 'ownerAction'> = {
  find: async () => {
    throw new Error('must not read');
  },
  show: async () => {
    throw new Error('must not read');
  },
  ownerAction: async () => {
    throw new Error('must not mutate');
  },
};

async function call(
  handler: RouteHandler,
  body?: unknown,
  standing: CallStanding = ownerStanding(),
  params: [string, string][] = [],
  /** A client sends its request id with every call; a case that wants it missing says so. */
  requestId: string | null = 'req-1',
) {
  try {
    const response = await handler({
      ...standing,
      params: new Map(params),
      request: {
        method: body === undefined ? 'GET' : 'POST',
        path: '/v1/machine/agenda',
        query: new Map(),
        headers: new Map(requestId === null ? [] : [['x-fy-request-id', requestId]]),
        arrival: testArrival(owner()),
        text: async () => (body === undefined ? '' : JSON.stringify(body)),
      },
    });
    return { status: response.status, json: () => JSON.parse(response.body) };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { status: error.status, json: () => ({ error: error.message, code: error.code }) };
  }
}

test('R-0044 roll-up round-trips full items in sessions and never splits a ferret across pages', async () => {
  const store = new StubAsksV2Store();
  await raiseAsk(store, 'z', 'z1');
  await raiseAsk(store, 'a', 'a1');
  await raiseAsk(store, 'a', 'a2');
  const rollup = new AgendaRollup(store.view('agenda'));
  const first = AgendaOpenPageSchema.parse(JSON.parse(JSON.stringify(await rollup.page({ limit: 1 }))));
  expect(first.sessions.map(group => group.sessionId)).toEqual(['a']);
  expect(first.sessions[0]?.items.map(item => item.id)).toEqual(['A3', 'A2']);
  expect(first.next).toBe('a');
  const last = AgendaOpenPageSchema.parse(await rollup.page({ after: first.next, limit: 1 }));
  expect(last.sessions.map(group => [group.sessionId, group.items.map(item => item.id)])).toEqual([['z', ['A1']]]);
  expect(last.next).toBeUndefined();
  const response = await call(routes(store.view('agenda'))['GET /v1/agenda/open']);
  expect(response.status).toBe(200);
  expect(AgendaOpenPageSchema.parse(response.json()).sessions).toHaveLength(2);
  expect(AgendaOpenPageSchema.parse({ sessions: [] })).toEqual({ sessions: [] });
});

test('a ferret with many open asks: every one is in the roll-up, in groups a reader of any age takes, and no page splits the ferret', async () => {
  const store = new StubAsksV2Store();
  for (let at = 1; at <= 61; at += 1) await raiseAsk(store, 'busy', `b${at}`);
  await raiseAsk(store, 'quiet', 'q1');
  const rollup = new AgendaRollup(store.view('agenda'));
  const page = AgendaOpenPageSchema.parse(await rollup.page({ limit: 30 }));
  expect(page.sessions.map(group => [group.sessionId, group.items.length])).toEqual([
    ['busy', 20],
    ['busy', 20],
    ['busy', 20],
    ['busy', 1],
  ]);
  expect(new Set(page.sessions.flatMap(group => group.items.map(item => item.id))).size).toBe(61);
  expect(page.next).toBe('busy');
  const after = AgendaOpenPageSchema.parse(await rollup.page({ limit: 30, after: page.next }));
  expect(after.sessions.map(group => [group.sessionId, group.items.length])).toEqual([['quiet', 1]]);
});

test('the machine with more than twenty open asks of its own: the list and the answer to an act hold them all', async () => {
  const store = new StubAsksV2Store();
  for (let at = 1; at <= 23; at += 1) await raiseMachine(store, `The ${at}. disk is full`);
  const handlers = routes(store.view('agenda'));
  const listed = await call(handlers['GET /v1/machine/agenda']);
  expect(listed.status).toBe(200);
  expect((listed.json() as { items: unknown[] }).items).toHaveLength(23);
  const snoozed = await call(handlers['POST /v1/machine/agenda'], { action: 'snooze', id: 'A1', until: UNTIL });
  expect(snoozed.status).toBe(200);
  expect((snoozed.json() as { items: unknown[] }).items).toHaveLength(23);
});

test('R-0044 a ferret with no open ask is not in the roll-up', async () => {
  const store = new StubAsksV2Store();
  const ref = await raiseAsk(store, 'quiet', 'q1');
  await raiseAsk(store, 'busy', 'b1');
  await store.view('quiet').close(ref, { reason: 'withdrawn' }, { requestId: 'close-1' as never });
  expect(
    (await new AgendaRollup(store.view('agenda')).page({ limit: 5 })).sessions.map(session => session.sessionId),
  ).toEqual(['busy']);
});

test('R-0044 a machine-only board leaves the conversation roll-up empty', async () => {
  const store = new StubAsksV2Store();
  await raiseMachine(store, 'machine-only');
  const agenda = store.view('agenda');
  expect(DAEMON_AGENDA_ID).toBe('machine-agenda');
  expect(await new AgendaRollup(agenda).page({ limit: 1 })).toEqual({ sessions: [] });
  expect((await new MachineAgendaView(agenda, () => AT).list()).items).toHaveLength(1);
});

test('R-0044 machine items never consume the conversation page limit or cursor', async () => {
  const store = new StubAsksV2Store();
  // The reserved id sorts before both ferret ids, so including it would take the whole first page.
  await raiseMachine(store, 'machine-first');
  await raiseMachine(store, 'machine-second');
  await raiseAsk(store, 'n-ferret', 'first-conversation');
  await raiseAsk(store, 'z-ferret', 'last-conversation');
  const rollup = new AgendaRollup(store.view('agenda'));
  const first = await rollup.page({ limit: 1 });
  expect(first.sessions.map(session => session.sessionId)).toEqual(['n-ferret']);
  expect(first.next).toBe('n-ferret');
  const last = await rollup.page({ after: first.next, limit: 1 });
  expect(last.sessions.map(session => session.sessionId)).toEqual(['z-ferret']);
  expect(last.next).toBeUndefined();
  expect((await rollup.page({ after: DAEMON_AGENDA_ID, limit: 2 })).sessions.map(session => session.sessionId)).toEqual(
    ['n-ferret', 'z-ferret'],
  );
});

test('R-0110 R-0111 machine reads round-trip a complete list snapshot and an item', async () => {
  const store = new StubAsksV2Store();
  await raiseMachine(store, 'Choose a colour');
  await raiseAsk(store, 'f1', 'not-the-machines');
  const handlers = routes(store.view('agenda'));
  const response = await call(handlers['GET /v1/machine/agenda']);
  expect(response.status).toBe(200);
  const board = DaemonAgendaSchema.parse(response.json());
  expect(board).toMatchObject({ sessionId: DAEMON_AGENDA_ID, count: 1, resolved: [] });
  // Only the machine's own asks: a ferret's ask is the roll-up's.
  expect(board.items.map(each => [each.id, each.subject])).toEqual([['A1', 'Choose a colour']]);
  expect(
    (await call(handlers['GET /v1/machine/agenda/:id'], undefined, ownerStanding(), [['id', 'A1']])).json(),
  ).toMatchObject({ id: 'A1', subject: 'Choose a colour' });
  expect((await call(handlers['GET /v1/machine/agenda/:id'], undefined, ownerStanding(), [['id', 'A99']])).status).toBe(
    404,
  );
});

test('R-0305 machine POST forwards all four verbs with id, note and snooze time', async () => {
  const store = new StubAsksV2Store();
  await raiseMachine(store, 'Ready');
  const { asks, applied } = recording(store);
  const handlers = routes(asks);
  for (const action of [
    { action: 'dismiss', id: 'A1', note: 'Clear this.' },
    { action: 'snooze', id: 'A1', until: UNTIL },
    { action: 'unsnooze', id: 'A1' },
    { action: 'resolve', id: 'A1', note: 'Checked.' },
  ]) {
    const result = await call(handlers['POST /v1/machine/agenda'], action);
    expect(result.status).toBe(200);
    expect(DaemonAgendaSchema.parse(result.json()).sessionId).toBe(DAEMON_AGENDA_ID);
    const { id, ...verb } = action;
    // v2 applies every verb once per request id, and the caller rides with it: this one is the owner at the host.
    expect(applied.at(-1)).toEqual({
      action: { ...verb, ask: id } as never,
      meta: { requestId: 'req-1' as never, by: 'host' },
    });
  }
  for (const body of [
    { action: 'dismiss', ask: 'A1' },
    { action: 'resolve', id: 'A1', response: {} },
    { action: 'snooze', id: 'A1' },
  ]) {
    expect((await call(handlers['POST /v1/machine/agenda'], body)).status).toBe(400);
  }
  expect(applied).toHaveLength(4);
});

test('machine POST: a snooze or unsnooze with no request id takes a fresh one, so Agenda still applies it once', async () => {
  const store = new StubAsksV2Store();
  await raiseMachine(store, 'Ready');
  const { asks, applied } = recording(store);
  const handlers = routes(asks);
  await call(
    handlers['POST /v1/machine/agenda'],
    { action: 'snooze', id: 'A1', until: UNTIL },
    ownerStanding(),
    [],
    null,
  );
  await call(handlers['POST /v1/machine/agenda'], { action: 'unsnooze', id: 'A1' }, ownerStanding(), [], null);
  const ids = applied.map(each => String(each.meta.requestId));
  expect(ids).toHaveLength(2);
  expect(ids.every(id => id.startsWith('agenda.'))).toBe(true);
  expect(new Set(ids).size).toBe(2);
});

test('machine POST refuses an answer with no request id, and names the id a resend must keep', async () => {
  const handlers = routes(untouched);
  for (const action of [
    { action: 'dismiss', id: 'A1' },
    { action: 'resolve', id: 'A1' },
  ]) {
    const refused = await call(handlers['POST /v1/machine/agenda'], action, ownerStanding(), [], null);
    expect(refused.status).toBe(400);
    expect(refused.json()).toMatchObject({ code: 'missing_request_id' });
  }
});

test('machine POST answers a reused request id with 409 request_id_reused', async () => {
  const store = new StubAsksV2Store();
  await raiseMachine(store, 'First');
  await raiseMachine(store, 'Second');
  const handlers = routes(store.view('agenda'));
  expect((await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' })).status).toBe(200);
  // The same request id for another ask is a different request: Asks refuses it rather than mistake it for the first.
  const refused = await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A2' });
  expect(refused.status).toBe(409);
  expect(refused.json()).toMatchObject({ code: 'request_id_reused' });
});

test('machine POST carries WHO sent the id: a paired device is not the host', async () => {
  const store = new StubAsksV2Store();
  await raiseMachine(store, 'Ready');
  const { asks, applied } = recording(store);
  const handlers = routes(asks);
  await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' });
  await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' }, deviceStanding('phone'));
  await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' }, deviceStanding('tablet'));
  const by = applied.map(each => each.meta.by);
  expect(by).toHaveLength(3);
  expect(new Set(by).size).toBe(3);
  expect(by[1]).toMatch(/phone$/u);
});

test('machine POST names the host ONE identity whichever client header the host credential carried', async () => {
  const store = new StubAsksV2Store();
  await raiseMachine(store, 'Ready');
  const { asks, applied } = recording(store);
  const handlers = routes(asks);
  // The same host credential, as `fy` (admin-cli) and as the app (admin-ui): the client header only attributes.
  await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' }, ownerStanding('cli'));
  await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' }, ownerStanding('ui'));
  await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' }, deviceStanding('phone'));
  await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' }, deviceStanding('tablet'));
  const by = applied.map(each => each.meta.by);
  expect(by).toHaveLength(4);
  expect(by[0]).toBe(by[1]);
  expect(new Set(by).size).toBe(3);
});

test('machine POST answers a resent request id with the board, and Asks applies it once', async () => {
  const store = new StubAsksV2Store();
  await raiseMachine(store, 'Ready');
  const { asks, applied } = recording(store, 'through');
  const handlers = routes(asks);
  const sent = await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' });
  const resent = await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' });
  expect(sent.status).toBe(200);
  expect(resent.status).toBe(200);
  expect(DaemonAgendaSchema.parse(resent.json())).toEqual(DaemonAgendaSchema.parse(sent.json()));
  expect(DaemonAgendaSchema.parse(resent.json()).resolved.map(each => each.id)).toEqual(['A1']);
  // Both were sent to Asks under the one request id; it answered the second from the first (the ask's version is unchanged).
  expect(applied.map(each => each.meta.requestId)).toEqual(['req-1', 'req-1']);
  expect((await store.view('agenda').show('A1' as never))?.version).toBe(2);
});

test('G40 machine owner routes refuse ferret and warden standing before reading or mutating', async () => {
  const handlers = routes(untouched);
  for (const standing of [ferretStanding('f1' as FerretId), wardenStanding('f1' as FerretId)]) {
    expect((await call(handlers['GET /v1/machine/agenda'], undefined, standing)).status).toBe(403);
    expect((await call(handlers['POST /v1/machine/agenda'], { action: 'dismiss', id: 'A1' }, standing)).status).toBe(
      403,
    );
  }
});

test('R-0305 engine refusals retain HTTP status and words', async () => {
  const store = new StubAsksV2Store();
  const agenda = store.view('agenda');
  const refusing = (error: Error) =>
    routes({
      find: query => agenda.find(query),
      show: ref => agenda.show(ref),
      ownerAction: async () => {
        throw error;
      },
    });
  const gone = await call(refusing(new AskNotFoundError('A1'))['POST /v1/machine/agenda'], {
    action: 'dismiss',
    id: 'A1',
  });
  expect(gone).toMatchObject({ status: 404 });
  expect(gone.json()).toMatchObject({ error: 'no ask A1' });
  const forbidden = await call(
    refusing(new AskForbiddenError('these actions belong to the machine agenda'))['POST /v1/machine/agenda'],
    { action: 'dismiss', id: 'A1' },
  );
  expect(forbidden).toMatchObject({ status: 403 });
  expect(forbidden.json()).toMatchObject({ error: 'these actions belong to the machine agenda' });
});

test('R-0305 the stub keeps a snoozed item until unsnoozed and records the owner close', async () => {
  const store = new StubAsksV2Store();
  const ref = await raiseMachine(store, 'Ready');
  const machine = new MachineAgendaView(store.view('agenda'), () => AT);
  const sent = (n: number) => ({ id: `owner-${String(n)}`, by: 'host' });
  expect(
    (await machine.act({ action: 'snooze', id: ref, until: UNTIL as never }, sent(1))).items[0]?.parked?.reason,
  ).toBe('snoozed');
  expect((await machine.act({ action: 'unsnooze', id: ref }, sent(2))).items[0]?.parked).toBeUndefined();
  const closed = await machine.act({ action: 'dismiss', id: ref, note: 'Read.' }, sent(3));
  expect(closed.items).toEqual([]);
  expect(closed.resolved[0]).toMatchObject({ id: ref, resolvedBy: 'human', disposition: 'dismissed' });
});

test('the roll-up answers an etag, a held page is a 304, and view=summary leaves the long prose off every item', async () => {
  const store = new StubAsksV2Store();
  await raiseAsk(store, 'a', 'a1');
  const open = routes(store.view('agenda'))['GET /v1/agenda/open'];
  const read = async (query: [string, string[]][], headers: [string, string][] = []) =>
    await open({
      ...ownerStanding(),
      params: new Map(),
      request: {
        method: 'GET',
        path: '/v1/agenda/open',
        query: new Map(query),
        headers: new Map(headers),
        arrival: testArrival(owner()),
        text: async () => '',
      },
    });
  const first = await read([]);
  const tag = first.headers?.get('etag');
  expect(tag).toMatch(/^"/u);
  const held = await read([], [['if-none-match', tag as string]]);
  expect(held.status).toBe(304);
  const summary = AgendaOpenPageSchema.parse(JSON.parse((await read([['view', ['summary']]])).body));
  for (const item of summary.sessions[0]?.items ?? [])
    for (const field of AGENDA_SUMMARY_OMITS) expect(field in item).toBe(false);
});

test('joining items: declared here and mounted with the very handlers Asks gave; an Asks without them answers 503, never a throw at build', async () => {
  const declared = manifest.actions.routes.map(route => route.key);
  for (const key of ITEM_JOIN_ROUTE_KEYS) expect(declared).toContain(key);
  const given = Object.fromEntries(ITEM_JOIN_ROUTE_KEYS.map(key => [key, async () => ({ marker: key })])) as never;
  const built = agendaRoutes({ joins: given } as unknown as AgendaRouteParts);
  for (const key of ITEM_JOIN_ROUTE_KEYS) expect(built[key] as unknown).toBe((given as Record<string, unknown>)[key]);
  const bare = agendaRoutes({} as unknown as AgendaRouteParts);
  for (const key of ITEM_JOIN_ROUTE_KEYS) {
    const refused = await (bare[key] as unknown as (call: never) => Promise<unknown>)({} as never).catch(
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ status: 503, message: 'joining items is not available on this build' });
  }
});
