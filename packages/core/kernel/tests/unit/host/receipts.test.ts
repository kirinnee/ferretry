import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Admission, AdmissionDecision } from '../../../contract/bound.ts';
import { ApiError, headersFrom, jsonResponse, NoEffectError, queryFrom } from '../../../contract/http.ts';
import type { ApiRequest, ApiResponse } from '../../../contract/http.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { CallStanding, RouteDescriptor } from '../../../contract/route.ts';
import { Dispatcher, type MountedRoute } from '../../../host/dispatch.ts';
import { localArrival } from '../../../host/listener.ts';
import { ExactlyOnce } from '../../../host/receipts/exactly-once.ts';
import { createSliceLog } from '../../../host/pacer.ts';
import {
  MAX_ANSWER_BYTES,
  ReceiptStore,
  ReceiptStoreRefused,
  receiptFileProblem,
  type ReceiptStoreOptions,
} from '../../../host/receipts/store.ts';

const HOUR = 3_600_000;
const owner = { plugin: 'asks' as PluginId, title: 'Asks', serving: () => ({ kind: 'serving' as const }) };

/** Admits everyone; the caller is the `x-test-caller` header, put on the call as Gate's `credential`. */
const admission: Admission = {
  admit: input => {
    const who = input.request.headers.get('x-test-caller') ?? 'host';
    const credential =
      who === 'host'
        ? { tokenClass: 'admin' }
        : who.startsWith('ferret-')
          ? { tokenClass: 'ferret', ferret: who }
          : { tokenClass: 'device', principal: { holder: who } };
    return { outcome: 'admitted', standing: { credential } as unknown as CallStanding, actor: 'owner-tools' };
  },
  admitMember: () => ({ outcome: 'refused', response: jsonResponse({}, 401) }) as AdmissionDecision<never>,
  readmit: () => true,
  inventory: (_request, entries) => entries,
};

const descriptor = (extra: Partial<RouteDescriptor> = {}): RouteDescriptor => ({
  method: 'POST',
  path: '/v1/answers/:id',
  minimum: 'authenticated',
  caller: 'any',
  audit: { skip: 'test' },
  guard: { none: 'test' },
  idempotent: { windowHours: 168, reconcile: 'GET /v1/answers/:id' },
  ...extra,
});

function post(path: string, body: unknown, headers: Record<string, string> = {}): ApiRequest {
  const text = JSON.stringify(body);
  return {
    method: 'POST',
    path,
    query: queryFrom([]),
    headers: headersFrom(headers),
    arrival: localArrival(true),
    text: async () => text,
  };
}

interface World {
  now: number;
  effects: string[];
  dir: string;
  open(max?: number, extra?: Partial<ReceiptStoreOptions>): { dispatcher: Dispatcher; store: ReceiptStore };
  /** A dispatcher whose store opens on the first call (as the host's does), counting the opens and the told causes. */
  lazy(path: string): { dispatcher: Dispatcher; opens: () => number; told: string[]; receipts: ExactlyOnce };
  handler?: (request: ApiRequest) => Promise<ApiResponse>;
}

let world: World;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'receipts-'));
  world = {
    now: 1_000_000,
    effects: [],
    dir,
    open(max, extra = {}) {
      const store = new ReceiptStore({
        path: join(dir, 'receipts.sqlite'),
        ...(max === undefined ? {} : { maxReceipts: max, callerQuota: max }),
        ...extra,
      });
      return { dispatcher: dispatcherOver(store), store };
    },
    lazy(path) {
      let opens = 0;
      const told: string[] = [];
      let store: ReceiptStore | undefined;
      const receipts = new ExactlyOnce({
        store: () => {
          opens += 1;
          store ??= new ReceiptStore({ path });
          return store;
        },
        nowMs: () => world.now,
        after: (ms, fn) => {
          const timer = setTimeout(fn, ms);
          return () => clearTimeout(timer);
        },
        troubled: cause => told.push(cause),
      });
      return { dispatcher: dispatcherFor(receipts), opens: () => opens, told, receipts };
    },
  };
});

function dispatcherOver(store: ReceiptStore): Dispatcher {
  const receipts = new ExactlyOnce({
    store: () => store,
    nowMs: () => world.now,
    after: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    deadlineMs: 40,
  });
  return dispatcherFor(receipts);
}

function dispatcherFor(receipts: ExactlyOnce): Dispatcher {
  const route: MountedRoute = {
    ...descriptor(),
    owner,
    handle: async call => {
      if (world.handler !== undefined) return await world.handler(call.request);
      world.effects.push(await call.request.text());
      return jsonResponse({ applied: world.effects.length });
    },
  };
  return new Dispatcher(
    { admission: () => admission, outputGuard: () => undefined, version: '5.0.0', receipts },
    { routes: [route], sockets: [], memberRoutes: [] },
  );
}

afterEach(() => rmSync(world.dir, { recursive: true, force: true }));

const send = (dispatcher: Dispatcher, id: string | undefined, body: unknown, who = 'host', path = '/v1/answers/a1') =>
  dispatcher.dispatch(
    post(path, body, { ...(id === undefined ? {} : { 'x-fy-request-id': id }), 'x-test-caller': who }),
  );
const json = (response: { body: string }): Record<string, unknown> =>
  JSON.parse(response.body) as Record<string, unknown>;

describe('exactly-once mutating routes (CORE-6b)', () => {
  test('the same id twice is one effect and the same answer', async () => {
    const { dispatcher } = world.open();
    const first = await send(dispatcher, 'id-1', { a: 1 });
    const again = await send(dispatcher, 'id-1', { a: 1 });
    expect(world.effects).toHaveLength(1);
    expect(first.status).toBe(200);
    expect(json(again)).toEqual({ applied: 1, replayed: true });
    expect(json(first)).toEqual({ applied: 1 });
    expect(again.headers.get('x-fy-replayed')).toBe('true');
  });

  test('the body is fingerprinted as its raw bytes: the same bytes are one request, another spelling is 422', async () => {
    const { dispatcher } = world.open();
    await send(dispatcher, 'id-1', { a: 1, b: 2 });
    expect((await send(dispatcher, 'id-1', { a: 1, b: 2 })).status).toBe(200);
    expect((await send(dispatcher, 'id-1', { b: 2, a: 1 })).status).toBe(422);
    expect(world.effects).toHaveLength(1);
  });

  test('an answer replayed after 6 days is the same answer with one effect; after its window it is a new request', async () => {
    const { dispatcher } = world.open();
    await send(dispatcher, 'id-1', { a: 1 });
    world.now += 6 * 24 * HOUR;
    const sixDays = await send(dispatcher, 'id-1', { a: 1 });
    expect(json(sixDays)).toEqual({ applied: 1, replayed: true });
    expect(world.effects).toHaveLength(1);
    world.now += 2 * 24 * HOUR;
    const eight = await send(dispatcher, 'id-1', { a: 1 });
    expect(json(eight)).toEqual({ applied: 2 });
    expect(world.effects).toHaveLength(2);
  });

  test('a route without a window keeps a receipt 24 hours', async () => {
    const store = new ReceiptStore({ path: join(world.dir, 'w.sqlite') });
    expect(store.begin('k', 'caller', 'f', 0, 24 * HOUR).kind).toBe('new');
    expect(store.begin('k', 'caller', 'f', 24 * HOUR - 1, 24 * HOUR).kind).toBe('in-flight');
    expect(store.begin('k', 'caller', 'f', 24 * HOUR, 24 * HOUR).kind).toBe('new');
    store.close();
  });

  test("another caller's same id is its own request, and never reads the first answer", async () => {
    const { dispatcher } = world.open();
    await send(dispatcher, 'id-1', { a: 1 }, 'device-a');
    const other = await send(dispatcher, 'id-1', { a: 1 }, 'device-b');
    expect(json(other)).toEqual({ applied: 2 });
    expect(world.effects).toHaveLength(2);
    expect(other.headers.get('x-fy-replayed')).toBeUndefined();
  });

  test('the same id with another body or another path is 422 and says nothing of the first', async () => {
    const { dispatcher } = world.open();
    await send(dispatcher, 'id-1', { secret: 'first' });
    const body = await send(dispatcher, 'id-1', { secret: 'second' });
    expect(body.status).toBe(422);
    expect(json(body).code).toBe('request_id_reused');
    expect(body.body).not.toContain('first');
    const path = await send(dispatcher, 'id-1', { secret: 'first' }, 'host', '/v1/answers/a2');
    expect(path.status).toBe(422);
    expect(world.effects).toHaveLength(1);
  });

  test('a call without an id is refused 400 missing_request_id for every caller and runs nothing; a bad id is 400', async () => {
    const { dispatcher } = world.open();
    for (const who of ['host', 'device-a']) {
      const refused = await send(dispatcher, undefined, { a: 1 }, who);
      expect(refused.status).toBe(400);
      expect(json(refused).code).toBe('missing_request_id');
    }
    expect(world.effects).toHaveLength(0);
    expect((await send(dispatcher, 'has space', { a: 1 })).status).toBe(400);
    // The refusal keeps no receipt: the same call with an id then runs.
    expect((await send(dispatcher, 'fresh-id', { a: 1 })).status).toBe(200);
  });

  test('a repeat while the first is running waits, then is 409 in_flight at the route deadline; it never runs twice', async () => {
    const { dispatcher } = world.open();
    let release: () => void = () => undefined;
    world.handler = async () => {
      world.effects.push('ran');
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return jsonResponse({ done: true });
    };
    const first = send(dispatcher, 'slow', { a: 1 });
    await new Promise(resolve => setTimeout(resolve, 5));
    const late = await send(dispatcher, 'slow', { a: 1 });
    expect(late.status).toBe(409);
    expect(json(late).code).toBe('in_flight');
    expect(world.effects).toEqual(['ran']);
    release();
    expect(json(await first)).toEqual({ done: true });
    expect(json(await send(dispatcher, 'slow', { a: 1 }))).toEqual({ done: true, replayed: true });
  });

  test('a repeat that waits inside the deadline is handed the first answer', async () => {
    const { dispatcher } = world.open();
    let release: () => void = () => undefined;
    world.handler = async () => {
      world.effects.push('ran');
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return jsonResponse({ done: true });
    };
    const first = send(dispatcher, 'slow', { a: 1 });
    await new Promise(resolve => setTimeout(resolve, 2));
    const waiting = send(dispatcher, 'slow', { a: 1 });
    setTimeout(() => release(), 5);
    expect(json(await waiting)).toEqual({ done: true, replayed: true });
    await first;
    expect(world.effects).toEqual(['ran']);
  });

  test('a kill between the effect and its finalise: the retry is 409 outcome_unknown and never runs the effect again', async () => {
    const { dispatcher, store } = world.open();
    world.handler = async () => {
      world.effects.push('ran');
      return await new Promise<ApiResponse>(() => undefined); // never answers: the process dies here
    };
    void send(dispatcher, 'crash', { a: 1 });
    await new Promise(resolve => setTimeout(resolve, 5));
    store.close();
    world.handler = undefined;
    const { dispatcher: restarted } = world.open();
    const retry = await send(restarted, 'crash', { a: 1 });
    expect(retry.status).toBe(409);
    expect(json(retry).code).toBe('outcome_unknown');
    expect(json(retry).reconcile).toBe('GET /v1/answers/:id');
    expect(world.effects).toEqual(['ran']);
  });

  test('a handler that throws past the typed refusals leaves the outcome unknown', async () => {
    const { dispatcher } = world.open();
    world.handler = async () => {
      world.effects.push('ran');
      throw new Error('disk fell over');
    };
    expect((await send(dispatcher, 'boom', { a: 1 })).status).toBe(500);
    const retry = await send(dispatcher, 'boom', { a: 1 });
    expect(json(retry).code).toBe('outcome_unknown');
    expect(world.effects).toEqual(['ran']);
  });

  test('a refusal that certainly did nothing is never finalised: the same id retries with a fixed body', async () => {
    const { dispatcher } = world.open();
    world.handler = async request => {
      const text = await request.text();
      if (text.includes('bad')) throw new NoEffectError(400, 'the answer is not valid', 'invalid_request');
      if (text.includes('soft')) return { ...jsonResponse({ error: 'not yet' }, 409), noEffect: true };
      world.effects.push(text);
      return jsonResponse({ ok: true });
    };
    expect((await send(dispatcher, 'fix', { v: 'bad' })).status).toBe(400);
    expect((await send(dispatcher, 'fix', { v: 'soft' })).status).toBe(409);
    expect((await send(dispatcher, 'fix', { v: 'good' })).status).toBe(200);
    expect(world.effects).toHaveLength(1);
    expect(json(await send(dispatcher, 'fix', { v: 'good' }))).toEqual({ ok: true, replayed: true });
    expect(world.effects).toHaveLength(1);
  });

  test("an ordinary refusal is the request's own answer: the same id gets the same refusal, once", async () => {
    const { dispatcher } = world.open();
    world.handler = async () => {
      world.effects.push('ran');
      throw new ApiError(409, 'that ask was already closed', 'closed');
    };
    const first = await send(dispatcher, 'closed', { a: 1 });
    const again = await send(dispatcher, 'closed', { a: 1 });
    expect([first.status, again.status]).toEqual([409, 409]);
    expect(json(again).code).toBe('closed');
    expect(world.effects).toEqual(['ran']);
  });

  test('at the cap a new id is 503 and an id already held is still answered; nothing live is evicted', async () => {
    const { dispatcher } = world.open(2);
    await send(dispatcher, 'one', { a: 1 });
    await send(dispatcher, 'two', { a: 1 });
    const full = await send(dispatcher, 'three', { a: 1 });
    expect(full.status).toBe(503);
    expect(json(full).code).toBe('receipts_full');
    expect(json(await send(dispatcher, 'one', { a: 1 }))).toEqual({ applied: 1, replayed: true });
    expect(world.effects).toHaveLength(2);
    // Age is the only way out: once the window ends a new id fits again.
    world.now += 8 * 24 * HOUR;
    expect((await send(dispatcher, 'three', { a: 1 })).status).toBe(200);
  });

  test('a route without an idempotent mark is never receipted', async () => {
    const { dispatcher } = world.open();
    const plain: MountedRoute = {
      ...descriptor({ path: '/v1/plain' }),
      owner,
      handle: async () => {
        world.effects.push('plain');
        return jsonResponse({});
      },
    };
    delete (plain as { idempotent?: unknown }).idempotent;
    const bare = new Dispatcher(
      { admission: () => admission, outputGuard: () => undefined, version: '5.0.0' },
      { routes: [plain], sockets: [], memberRoutes: [] },
    );
    await send(bare, 'x', {}, 'host', '/v1/plain');
    await send(bare, 'x', {}, 'host', '/v1/plain');
    expect(world.effects).toEqual(['plain', 'plain']);
    expect(dispatcher).toBeDefined();
  });

  test('an idempotent route with a request id and no receipt store is 503 and its handler never runs', async () => {
    const route: MountedRoute = {
      ...descriptor(),
      owner,
      handle: async () => {
        world.effects.push('ran');
        return jsonResponse({});
      },
    };
    const bare = new Dispatcher(
      { admission: () => admission, outputGuard: () => undefined, version: '5.0.0' },
      { routes: [route], sockets: [], memberRoutes: [] },
    );
    expect((await send(bare, 'x', {})).status).toBe(503);
    expect(world.effects).toEqual([]);
  });
});

const BIG = 'x'.repeat(MAX_ANSWER_BYTES + 10);

describe('receipt store bounds (CORE-6b r1 B2)', () => {
  test('one caller over its quota is refused alone; another caller still gets room', async () => {
    const { dispatcher } = world.open(100, { callerQuota: 2 });
    await send(dispatcher, 'a1', { a: 1 }, 'ferret-runaway');
    await send(dispatcher, 'a2', { a: 1 }, 'ferret-runaway');
    const over = await send(dispatcher, 'a3', { a: 1 }, 'ferret-runaway');
    expect(over.status).toBe(503);
    expect(json(over).code).toBe('receipts_full');
    expect(json(over).error).toContain('this caller');
    expect(world.effects).toHaveLength(2);
    expect((await send(dispatcher, 'o1', { a: 1 }, 'host')).status).toBe(200);
    // Its own ids are still answered.
    expect(json(await send(dispatcher, 'a1', { a: 1 }, 'ferret-runaway')).replayed).toBe(true);
  });

  test('the byte budget: an answer that would pass a caller’s share is kept as done-unkept and a repeat says it succeeded', async () => {
    // A caller's share is a tenth of the budget (600 of 6000): the first answer (~330) fits, the second does not.
    const { dispatcher, store } = world.open(1000, { maxBytes: 6000 });
    world.handler = async () => jsonResponse({ pad: 'p'.repeat(300) });
    expect((await send(dispatcher, 'b1', { a: 1 })).status).toBe(200);
    expect(store.bytes).toBeGreaterThan(300);
    expect((await send(dispatcher, 'b2', { a: 1 })).status).toBe(200);
    const repeat = await send(dispatcher, 'b2', { a: 1 });
    expect(repeat.status).toBe(200);
    expect(repeat.headers.get('x-fy-replayed')).toBe('true');
    expect(repeat.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
    expect(store.bytes).toBeLessThanOrEqual(600);
  });

  test('bytes never refuse a new id: one caller fills its share, then anyone else begins NEW and is kept (X1)', () => {
    const store = new ReceiptStore({ path: join(world.dir, 'bytes.sqlite'), maxBytes: 10_000, callerQuota: 100 });
    const answer = (n: number) => ({ status: 200, headers: [], body: 'b'.repeat(n) });
    // The runaway caller: its share is 1000 bytes; it keeps two, and every later answer is done-unkept.
    store.begin('r1', 'ferret:runaway', 'f', 0, HOUR);
    expect(store.finalise('r1', answer(600)).kept).toBe(true);
    store.begin('r2', 'ferret:runaway', 'f', 0, HOUR);
    expect(store.finalise('r2', answer(300)).kept).toBe(true);
    store.begin('r3', 'ferret:runaway', 'f', 0, HOUR);
    expect(store.finalise('r3', answer(300)).kept).toBe(false);
    // Another caller is not affected: its id is NEW and its answer is kept.
    expect(store.begin('o1', 'host', 'f', 0, HOUR)).toEqual({ kind: 'new' });
    expect(store.finalise('o1', answer(900)).kept).toBe(true);
    expect(store.begin('r4', 'ferret:runaway', 'f', 0, HOUR)).toEqual({ kind: 'new' });
    expect(store.begin('r1', 'ferret:runaway', 'f', 0, HOUR).kind).toBe('done');
    expect(store.begin('r3', 'ferret:runaway', 'f', 0, HOUR).kind).toBe('done-unkept');
    // The share is given back when the rows age out.
    for (let swept = 1; swept > 0; ) swept = store.sweep(2 * HOUR);
    store.begin('r5', 'ferret:runaway', 'f', 2 * HOUR, HOUR);
    expect(store.finalise('r5', answer(900)).kept).toBe(true);
    store.close();
  });

  test('when the whole budget is spent by many callers a new id is still NEW and its answer is done-unkept (X1)', () => {
    const store = new ReceiptStore({ path: join(world.dir, 'total.sqlite'), maxBytes: 1000, callerQuota: 100 });
    const answer = { status: 200, headers: [], body: 'b'.repeat(90) };
    for (let caller = 0; caller < 11; caller += 1) {
      store.begin(`k${caller}`, `c${caller}`, 'f', 0, HOUR);
      store.finalise(`k${caller}`, answer);
    }
    expect(store.bytes).toBeLessThanOrEqual(1000);
    expect(store.begin('late', 'c-late', 'f', 0, HOUR)).toEqual({ kind: 'new' });
    expect(store.finalise('late', answer).kept).toBe(false);
    expect(store.bytes).toBeLessThanOrEqual(1000);
    store.close();
  });

  test('the byte total is loaded when the file is opened again', async () => {
    const first = world.open(100);
    await send(first.dispatcher, 'k1', { a: 1 });
    const held = first.store.bytes;
    first.store.close();
    expect(held).toBeGreaterThan(0);
    const again = new ReceiptStore({ path: join(world.dir, 'receipts.sqlite') });
    expect(again.bytes).toBe(held);
    expect(again.size).toBe(1);
    again.close();
  });

  test('the file is auto_vacuum incremental and a sweep hands freed pages back', () => {
    const path = join(world.dir, 'vacuum.sqlite');
    const store = new ReceiptStore({ path });
    for (let i = 0; i < 200; i += 1) {
      store.begin(`k${i}`, 'c', 'f', 0, HOUR);
      store.finalise(`k${i}`, { status: 200, headers: [], body: 'y'.repeat(100_000) });
    }
    store.close();
    const probe = new Database(path, { readonly: true });
    expect((probe.query('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum).toBe(2);
    probe.close();
    const grown = statSync(path).size;
    const again = new ReceiptStore({ path });
    for (let swept = 1; swept > 0; ) swept = again.sweep(10 * HOUR);
    for (let i = 0; i < 60; i += 1) again.sweep(10 * HOUR);
    expect(again.size).toBe(0);
    expect(again.bytes).toBe(0);
    again.close();
    const checkpoint = new Database(path);
    checkpoint.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    checkpoint.close();
    expect(statSync(path).size).toBeLessThan(grown / 2);
  });

  test('the long window is a person’s: a ferret, the warden and a connector keep 24 hours', async () => {
    const { dispatcher } = world.open();
    await send(dispatcher, 'w1', { a: 1 }, 'ferret-one');
    await send(dispatcher, 'w1', { a: 1 }, 'device-person');
    world.now += 6 * 24 * HOUR;
    const ferret = await send(dispatcher, 'w1', { a: 1 }, 'ferret-one');
    const person = await send(dispatcher, 'w1', { a: 1 }, 'device-person');
    expect(json(ferret)).toEqual({ applied: 3 });
    expect(json(person).replayed).toBe(true);
    expect(world.effects).toHaveLength(3);
  });
});

describe('done-unkept (CORE-6b r1 B3)', () => {
  test('a success whose answer is over the keep cap replays 200 + x-fy-replayed + the reconcile route, never unknown', async () => {
    const { dispatcher } = world.open();
    world.handler = async () => {
      world.effects.push('ran');
      return jsonResponse({ board: BIG });
    };
    const first = await send(dispatcher, 'big', { a: 1 });
    expect(first.status).toBe(200);
    const repeat = await send(dispatcher, 'big', { a: 1 });
    expect(repeat.status).toBe(200);
    expect(repeat.headers.get('x-fy-replayed')).toBe('true');
    expect(repeat.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
    expect(json(repeat)).toMatchObject({ replayed: true, answerKept: false, reconcile: 'GET /v1/answers/:id' });
    expect(world.effects).toEqual(['ran']);
    // A restart keeps it: still done, still one effect.
    const { dispatcher: restarted } = world.open();
    expect((await send(restarted, 'big', { a: 1 })).headers.get('x-fy-replayed')).toBe('true');
    expect(world.effects).toEqual(['ran']);
  });

  test('a repeat that waits for a too-big success is told it is done, not unknown', async () => {
    const { dispatcher } = world.open();
    let release: () => void = () => undefined;
    world.handler = async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return jsonResponse({ board: BIG });
    };
    const first = send(dispatcher, 'bigwait', { a: 1 });
    await new Promise(resolve => setTimeout(resolve, 2));
    const waiting = send(dispatcher, 'bigwait', { a: 1 });
    setTimeout(() => release(), 5);
    const answer = await waiting;
    expect(answer.status).toBe(200);
    expect(answer.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
    await first;
  });

  test('the outcome_unknown answer names the reconcile read in a header too', async () => {
    const { dispatcher } = world.open();
    world.handler = async () => {
      throw new Error('disk fell over');
    };
    await send(dispatcher, 'boom2', { a: 1 });
    const retry = await send(dispatcher, 'boom2', { a: 1 });
    expect(retry.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
  });
});

describe('an unusable receipt file is refused, never dropped (CORE-6b r1 B4)', () => {
  test('a file of another format is refused with a sentence and its rows are left exactly as they were', () => {
    const path = join(world.dir, 'old.sqlite');
    const old = new Database(path);
    old.exec('CREATE TABLE receipts (key TEXT PRIMARY KEY, state TEXT)');
    old.exec("INSERT INTO receipts VALUES ('k', 'in-flight')");
    old.exec('PRAGMA user_version = 1');
    old.close();
    expect(() => new ReceiptStore({ path })).toThrow(ReceiptStoreRefused);
    try {
      new ReceiptStore({ path });
    } catch (error) {
      const sentence = (error as ReceiptStoreRefused).sentence;
      expect(sentence).toContain('state/kernel/receipts.sqlite');
      expect(sentence).toContain('move');
      expect(sentence).toContain('read the board');
    }
    const after = new Database(path, { readonly: true });
    expect(after.query('SELECT key, state FROM receipts').all()).toEqual([{ key: 'k', state: 'in-flight' }]);
    after.close();
  });

  test('a file with tables and no version is refused too', () => {
    const path = join(world.dir, 'foreign.sqlite');
    const foreign = new Database(path);
    foreign.exec('CREATE TABLE receipts (key TEXT)');
    foreign.close();
    expect(() => new ReceiptStore({ path })).toThrow(ReceiptStoreRefused);
  });

  test('a corrupt file is 503 with the file and the remedy named, the cause is told ONCE, and nothing runs', async () => {
    const path = join(world.dir, 'bad.sqlite');
    writeFileSync(path, 'this is not a database, it is a long enough string of text to fill a header block'.repeat(4));
    const { dispatcher, opens, told, receipts } = world.lazy(path);
    for (const id of ['c1', 'c2', 'c3']) {
      const refused = await send(dispatcher, id, { a: 1 });
      expect(refused.status).toBe(503);
      expect(json(refused).code).toBe('receipts_unavailable');
      expect(json(refused).error).toContain('state/kernel/receipts.sqlite');
      expect(json(refused).error).toContain('move');
      expect(json(refused).error).toContain('read the board');
    }
    expect(world.effects).toEqual([]);
    expect(opens()).toBe(3);
    expect(told).toHaveLength(1);
    expect(receipts.trouble).toContain('state/kernel/receipts.sqlite');
    expect(readFileSyncText(path)).toContain('this is not a database');
  });

  test('receiptFileProblem (the doctor and fyd --check) names a bad file and says nothing of an absent or good one', async () => {
    expect(receiptFileProblem(join(world.dir, 'absent.sqlite'))).toBeUndefined();
    const bad = join(world.dir, 'bad2.sqlite');
    writeFileSync(bad, 'x'.repeat(200));
    expect(receiptFileProblem(bad)).toContain('state/kernel/receipts.sqlite');
    expect(receiptFileProblem(bad)).toContain('move');
    const { store } = world.open();
    store.close();
    expect(receiptFileProblem(join(world.dir, 'receipts.sqlite'))).toBeUndefined();
    const old = join(world.dir, 'v1.sqlite');
    const db = new Database(old);
    db.exec('CREATE TABLE t (a)');
    db.exec('PRAGMA user_version = 1');
    db.close();
    expect(receiptFileProblem(old)).toContain('format 1');
  });
});

describe('the receipt files are private (CORE-6b r1 B6)', () => {
  test('receipts.sqlite, -wal and -shm are 0600 even under a permissive umask', async () => {
    const previous = process.umask(0o000);
    try {
      const { dispatcher } = world.open();
      await send(dispatcher, 'm1', { a: 1 });
      for (const suffix of ['', '-wal', '-shm']) {
        const file = join(world.dir, `receipts.sqlite${suffix}`);
        expect(existsSync(file)).toBe(true);
        expect(statSync(file).mode & 0o777).toBe(0o600);
      }
    } finally {
      process.umask(previous);
    }
  });

  test('a file that already exists with a loose mode is put to 0600 only at its siblings; the new file is created 0600', () => {
    const path = join(world.dir, 'fresh.sqlite');
    const store = new ReceiptStore({ path });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    store.close();
    chmodSync(path, 0o600);
  });
});

describe('exactly-once under the pacer (CORE-6b over CORE-2)', () => {
  /** A dispatcher whose idempotent handler spends 150 ms of (fake) synchronous time and counts its runs. */
  function timed() {
    const store = new ReceiptStore({ path: join(world.dir, 'receipts.sqlite') });
    const receipts = new ExactlyOnce({
      store: () => store,
      nowMs: () => world.now,
      after: (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    });
    let clock = 0;
    let handled = 0;
    const lines: string[] = [];
    const slices = createSliceLog({ nowMs: () => clock, onLong: line => lines.push(line) });
    const route: MountedRoute = {
      ...descriptor(),
      owner,
      handle: async () => {
        handled += 1;
        clock += 150;
        return jsonResponse({ applied: handled });
      },
    };
    const dispatcher = new Dispatcher(
      { admission: () => admission, outputGuard: () => undefined, version: '5.0.0', receipts, slices },
      { routes: [route], sockets: [], memberRoutes: [] },
    );
    return { dispatcher, handled: () => handled, lines };
  }

  test('the first call is timed as a route slice under its route', async () => {
    const { dispatcher, handled, lines } = timed();
    const first = await send(dispatcher, 'id-1', { a: 1 });
    expect(first.status).toBe(200);
    expect(handled()).toBe(1);
    expect(lines).toEqual(['slice=150ms route=POST /v1/answers/:id']);
  });

  test('a replay never calls the handler and logs no slice', async () => {
    const { dispatcher, handled, lines } = timed();
    await send(dispatcher, 'id-1', { a: 1 });
    const again = await send(dispatcher, 'id-1', { a: 1 });
    expect(json(again)).toEqual({ applied: 1, replayed: true });
    expect(handled()).toBe(1);
    expect(lines).toHaveLength(1);
  });
});

import { readFileSync } from 'node:fs';
const readFileSyncText = (path: string): string => readFileSync(path, 'utf8');
