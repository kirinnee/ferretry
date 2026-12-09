import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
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
import { ReceiptStore } from '../../../host/receipts/store.ts';

const HOUR = 3_600_000;
const owner = { plugin: 'asks' as PluginId, title: 'Asks', serving: () => ({ kind: 'serving' as const }) };

/** Admits everyone; the caller is the `x-test-caller` header, put on the call as Gate's `credential`. */
const admission: Admission = {
  admit: input => {
    const who = input.request.headers.get('x-test-caller') ?? 'host';
    const credential = who === 'host' ? { tokenClass: 'admin' } : { tokenClass: 'device', principal: { holder: who } };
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
  open(max?: number): { dispatcher: Dispatcher; store: ReceiptStore };
  handler?: (request: ApiRequest) => Promise<ApiResponse>;
}

let world: World;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'receipts-'));
  world = {
    now: 1_000_000,
    effects: [],
    dir,
    open(max) {
      const store = new ReceiptStore({
        path: join(dir, 'receipts.sqlite'),
        ...(max === undefined ? {} : { maxReceipts: max }),
      });
      const receipts = new ExactlyOnce({
        store: () => store,
        nowMs: () => world.now,
        after: (ms, fn) => {
          const timer = setTimeout(fn, ms);
          return () => clearTimeout(timer);
        },
        deadlineMs: 40,
      });
      const route: MountedRoute = {
        ...descriptor(),
        owner,
        handle: async call => {
          if (world.handler !== undefined) return await world.handler(call.request);
          world.effects.push(await call.request.text());
          return jsonResponse({ applied: world.effects.length });
        },
      };
      const dispatcher = new Dispatcher(
        { admission: () => admission, outputGuard: () => undefined, version: '5.0.0', receipts },
        { routes: [route], sockets: [], memberRoutes: [] },
      );
      return { dispatcher, store };
    },
  };
});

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

  test('the same body in another key order is the same request', async () => {
    const { dispatcher } = world.open();
    await send(dispatcher, 'id-1', { a: 1, b: 2 });
    const again = await send(dispatcher, 'id-1', { b: 2, a: 1 });
    expect(again.status).toBe(200);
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
    expect(store.begin('k', 'f', 0, 24 * HOUR).kind).toBe('new');
    expect(store.begin('k', 'f', 24 * HOUR - 1, 24 * HOUR).kind).toBe('in-flight');
    expect(store.begin('k', 'f', 24 * HOUR, 24 * HOUR).kind).toBe('new');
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
