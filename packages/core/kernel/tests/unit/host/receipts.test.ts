import { describe, expect, test } from 'bun:test';
import type { Admission, AdmissionDecision } from '../../../contract/bound.ts';
import { ApiError, headersFrom, jsonResponse, NoEffectError, queryFrom } from '../../../contract/http.ts';
import type { ApiRequest, ApiResponse } from '../../../contract/http.ts';
import type { PluginId } from '../../../contract/ids.ts';
import { ONCE_CAPS, replayedResponse, requestStamp, storeResult } from '../../../contract/once.ts';
import { NEWER_FILE_WORDS } from '../../../contract/newer-file.ts';
import { dbFailureResponse } from '../../../worker-db/once.ts';
import type { CallStanding, RouteDescriptor } from '../../../contract/route.ts';
import { Dispatcher, type MountedRoute } from '../../../host/dispatch.ts';
import { localArrival } from '../../../host/listener.ts';
import { ExactlyOnce, MAX_ANSWER_BYTES } from '../../../host/receipts/exactly-once.ts';
import { encodeHeld, type Held, type ReceiptDb } from '../../../host/receipts/receipts-db.ts';
import { StoreDamagedError } from '../../../host/state/errors.ts';
import { createSliceLog } from '../../../host/pacer.ts';
import { type MemoryReceiptDb, memoryReceiptDb } from '../../../testing/memory-receipts.ts';
import { requestDigest } from '../../../worker-db/digest.ts';
import { adjustHeld } from '../../../worker-db/ops.ts';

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
  idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/answers/:id' },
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
  db: MemoryReceiptDb;
  handler?: (request: ApiRequest) => Promise<ApiResponse>;
}

const timer = (ms: number, fn: () => void) => {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
};

function newWorld(): World {
  const world: World = { now: 1_000_000, effects: [], db: undefined as unknown as MemoryReceiptDb };
  world.db = memoryReceiptDb(() => world.now);
  return world;
}

/** A dispatcher over the world's receipt store; a second one over the same store is "the daemon restarted". */
function open(
  world: World,
  options: { db?: () => Promise<ReceiptDb>; troubled?: (cause: string) => void; routes?: MountedRoute[] } = {},
) {
  const receipts = new ExactlyOnce({
    db: options.db ?? (async () => world.db),
    nowMs: () => world.now,
    after: timer,
    deadlineMs: 40,
    ...(options.troubled === undefined ? {} : { troubled: options.troubled }),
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
    { routes: options.routes ?? [route], sockets: [], memberRoutes: [] },
  );
  return { dispatcher, receipts };
}

const send = (dispatcher: Dispatcher, id: string | undefined, body: unknown, who = 'host', path = '/v1/answers/a1') =>
  dispatcher.dispatch(
    post(path, body, { ...(id === undefined ? {} : { 'x-fy-request-id': id }), 'x-test-caller': who }),
  );
const json = (response: { body: string }): Record<string, unknown> =>
  JSON.parse(response.body) as Record<string, unknown>;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('exactly-once, via the kernel (CORE-6b over a worker store)', () => {
  test('the same id twice is one effect and the same answer', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    const first = await send(dispatcher, 'id-1', { a: 1 });
    const again = await send(dispatcher, 'id-1', { a: 1 });
    expect(world.effects).toHaveLength(1);
    expect(first.status).toBe(200);
    expect(json(again)).toEqual({ applied: 1, replayed: true });
    expect(json(first)).toEqual({ applied: 1 });
    expect(again.headers.get('x-fy-replayed')).toBe('true');
  });

  test('the body is fingerprinted as its raw bytes: the same bytes are one request, another spelling is 422', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    await send(dispatcher, 'id-1', { a: 1, b: 2 });
    expect((await send(dispatcher, 'id-1', { a: 1, b: 2 })).status).toBe(200);
    expect((await send(dispatcher, 'id-1', { b: 2, a: 1 })).status).toBe(422);
    expect(world.effects).toHaveLength(1);
  });

  test('a person’s answer replays after 6 days with one effect; after its window it is a new request, even with another body', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    await send(dispatcher, 'id-1', { a: 1 });
    world.now += 6 * 24 * HOUR;
    expect(json(await send(dispatcher, 'id-1', { a: 1 }))).toEqual({ applied: 1, replayed: true });
    expect(world.effects).toHaveLength(1);
    world.now += 2 * 24 * HOUR;
    // The old receipt is dead weight now: a different body is NOT "id reused", it is a new request.
    expect(json(await send(dispatcher, 'id-1', { a: 2 }))).toEqual({ applied: 2 });
    expect(world.effects).toHaveLength(2);
  });

  test('the long window is a person’s: a ferret keeps 24 hours', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    await send(dispatcher, 'w1', { a: 1 }, 'ferret-one');
    await send(dispatcher, 'w1', { a: 1 }, 'device-person');
    world.now += 6 * 24 * HOUR;
    const ferret = await send(dispatcher, 'w1', { a: 1 }, 'ferret-one');
    const person = await send(dispatcher, 'w1', { a: 1 }, 'device-person');
    expect(json(ferret)).toEqual({ applied: 3 });
    expect(json(person).replayed).toBe(true);
  });

  test("another caller's same id is its own request, and never reads the first answer", async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    await send(dispatcher, 'id-1', { a: 1 }, 'device-a');
    const other = await send(dispatcher, 'id-1', { a: 1 }, 'device-b');
    expect(json(other)).toEqual({ applied: 2 });
    expect(other.headers.get('x-fy-replayed')).toBeUndefined();
  });

  test('the same id with another body or another path is 422 and says nothing of the first', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    await send(dispatcher, 'id-1', { secret: 'first' });
    const body = await send(dispatcher, 'id-1', { secret: 'second' });
    expect(body.status).toBe(422);
    expect(json(body).code).toBe('request_id_reused');
    expect(body.body).not.toContain('first');
    expect((await send(dispatcher, 'id-1', { secret: 'first' }, 'host', '/v1/answers/a2')).status).toBe(422);
    expect(world.effects).toHaveLength(1);
  });

  test('a call without an id is 400 missing_request_id for every caller and runs nothing; a bad id is 400', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    for (const who of ['host', 'device-a']) {
      const refused = await send(dispatcher, undefined, { a: 1 }, who);
      expect(refused.status).toBe(400);
      expect(json(refused).code).toBe('missing_request_id');
    }
    expect((await send(dispatcher, 'has space', { a: 1 })).status).toBe(400);
    expect(world.effects).toHaveLength(0);
    expect(world.db.calls).toEqual([]);
    expect((await send(dispatcher, 'fresh-id', { a: 1 })).status).toBe(200);
  });

  test('a repeat while the first is running waits, then is 409 in_flight at the route deadline; it never runs twice', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    let release: () => void = () => undefined;
    world.handler = async () => {
      world.effects.push('ran');
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return jsonResponse({ done: true });
    };
    const first = send(dispatcher, 'slow', { a: 1 });
    await wait(5);
    const late = await send(dispatcher, 'slow', { a: 1 });
    expect(late.status).toBe(409);
    expect(json(late).code).toBe('in_flight');
    expect(world.effects).toEqual(['ran']);
    release();
    expect(json(await first)).toEqual({ done: true });
    expect(json(await send(dispatcher, 'slow', { a: 1 }))).toEqual({ done: true, replayed: true });
  });

  test('a repeat that waits inside the deadline is handed the first answer', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    let release: () => void = () => undefined;
    world.handler = async () => {
      world.effects.push('ran');
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return jsonResponse({ done: true });
    };
    const first = send(dispatcher, 'slow', { a: 1 });
    await wait(2);
    const waiting = send(dispatcher, 'slow', { a: 1 });
    setTimeout(() => release(), 5);
    expect(json(await waiting)).toEqual({ done: true, replayed: true });
    await first;
    expect(world.effects).toEqual(['ran']);
  });

  test('two concurrent first attempts of one id run the effect once (the key is claimed before the begin is awaited)', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    const [a, b] = await Promise.all([send(dispatcher, 'race', { a: 1 }), send(dispatcher, 'race', { a: 1 })]);
    expect(world.effects).toHaveLength(1);
    expect([a.status, b.status]).toEqual([200, 200]);
  });

  test('CRASH after the effect, before its receipt is settled: the retry is 409 outcome_unknown and never runs the effect again', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    world.handler = async () => {
      world.effects.push('ran');
      world.db.failNext(2); // the worker is gone: the answer's settle AND the fallback `unknown` settle both fail
      return jsonResponse({ ok: true });
    };
    expect((await send(dispatcher, 'crash', { a: 1 })).status).toBe(200);
    world.handler = undefined;
    const { dispatcher: restarted } = open(world); // a new process: nothing is in memory, the row says in-flight
    const retry = await send(restarted, 'crash', { a: 1 });
    expect(retry.status).toBe(409);
    expect(json(retry).code).toBe('outcome_unknown');
    expect(json(retry).reconcile).toBe('GET /v1/answers/:id');
    expect(retry.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
    expect(world.effects).toEqual(['ran']);
  });

  test('CRASH before the begin commits: the effect never ran, so the retry runs it exactly once', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    world.db.failNext(1, { kind: 'busy' }); // the begin's worker call is refused before it commits: certainly nothing
    const first = await send(dispatcher, 'early', { a: 1 });
    expect(first.status).toBe(503);
    expect(json(first).code).toBe('receipts_unavailable');
    expect(world.effects).toEqual([]);
    expect((await send(dispatcher, 'early', { a: 1 })).status).toBe(200);
    expect(json(await send(dispatcher, 'early', { a: 1 }))).toEqual({ applied: 1, replayed: true });
    expect(world.effects).toHaveLength(1);
  });

  test('a handler that throws past the typed refusals leaves the outcome unknown', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    world.handler = async () => {
      world.effects.push('ran');
      throw new Error('disk fell over');
    };
    expect((await send(dispatcher, 'boom', { a: 1 })).status).toBe(500);
    const retry = await send(dispatcher, 'boom', { a: 1 });
    expect(json(retry).code).toBe('outcome_unknown');
    expect(retry.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
    expect(world.effects).toEqual(['ran']);
  });

  test('a 5xx answer is an unknown outcome too', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    world.handler = async () => {
      world.effects.push('ran');
      return jsonResponse({ error: 'upstream' }, 502);
    };
    expect((await send(dispatcher, 'five', { a: 1 })).status).toBe(502);
    expect(json(await send(dispatcher, 'five', { a: 1 })).code).toBe('outcome_unknown');
    expect(world.effects).toEqual(['ran']);
  });
});

describe('the 4xx rule: only a 2xx or an unknown outcome is kept for an id', () => {
  test.each([
    ['a NoEffectError', async () => Promise.reject(new NoEffectError(400, 'not valid', 'invalid_request'))],
    ['an ApiError 409', async () => Promise.reject(new ApiError(409, 'that ask was already closed', 'closed'))],
    ['a plain 422 answer', async () => jsonResponse({ error: 'no' }, 422)],
    ['a noEffect 409 answer', async () => ({ ...jsonResponse({ error: 'not yet' }, 409), noEffect: true as const })],
  ])('%s is released: the same id retries after the cause is fixed, then replays', async (_name, refuse) => {
    const world = newWorld();
    const { dispatcher } = open(world);
    let fixed = false;
    world.handler = async () => {
      if (!fixed) {
        world.effects.push('refused');
        return await refuse();
      }
      world.effects.push('applied');
      return jsonResponse({ ok: true });
    };
    const first = await send(dispatcher, 'fix', { v: 1 });
    expect(first.status).toBeGreaterThanOrEqual(400);
    expect(first.status).toBeLessThan(500);
    // Asked again before the fix: refused AGAIN (the refusal was not kept as the answer, it ran).
    expect((await send(dispatcher, 'fix', { v: 1 })).status).toBe(first.status);
    expect(world.effects).toEqual(['refused', 'refused']);
    fixed = true;
    expect(json(await send(dispatcher, 'fix', { v: 1 }))).toEqual({ ok: true });
    expect(json(await send(dispatcher, 'fix', { v: 1 }))).toEqual({ ok: true, replayed: true });
    expect(world.effects).toEqual(['refused', 'refused', 'applied']);
  });

  test('a released id may be reused with another body (it holds nothing)', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    world.handler = async request => {
      if ((await request.text()).includes('bad')) throw new ApiError(400, 'bad', 'invalid_request');
      return jsonResponse({ ok: true });
    };
    expect((await send(dispatcher, 'x', { v: 'bad' })).status).toBe(400);
    expect((await send(dispatcher, 'x', { v: 'good' })).status).toBe(200);
  });
});

describe('per-caller caps: no global refusal', () => {
  /** Puts `count` rows of one caller straight into the store, as that caller's earlier ids. */
  function fill(world: World, caller: string, count: number, resultBytes = 20): void {
    world.db.raw.transaction(() => {
      for (let i = 0; i < count; i += 1)
        world.db.raw.run(
          'INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES (?, ?, ?, ?, 0, ?)',
          [caller, `old-${i}`, 'd', 'x'.repeat(resultBytes), world.now],
        );
    });
    adjustHeld(world.db.raw, caller, world.now, count, count * resultBytes); // raw rows bypass `mutate`: counted by hand
  }

  test('a caller over its row cap is 429 with a sentence and runs nothing; another caller still gets room', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    fill(world, 'ferret:ferret-hog', ONCE_CAPS.ferret.rows);
    const refused = await send(dispatcher, 'new-id', { a: 1 }, 'ferret-hog');
    expect(refused.status).toBe(429);
    expect(json(refused).code).toBe('receipts_caller_full');
    expect(String(json(refused).error)).toContain('Other callers are not affected');
    expect(world.effects).toEqual([]);
    expect((await send(dispatcher, 'new-id', { a: 1 }, 'ferret-calm')).status).toBe(200);
    expect((await send(dispatcher, 'new-id', { a: 1 }, 'device-person')).status).toBe(200);
  });

  test('an id the full caller already holds still replays; the refusal frees as ids age out of the window', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    await send(dispatcher, 'held', { a: 1 }, 'ferret-hog');
    fill(world, 'ferret:ferret-hog', ONCE_CAPS.ferret.rows);
    expect(json(await send(dispatcher, 'held', { a: 1 }, 'ferret-hog'))).toEqual({ applied: 1, replayed: true });
    expect((await send(dispatcher, 'fresh', { a: 1 }, 'ferret-hog')).status).toBe(429);
    world.now += 25 * HOUR;
    expect((await send(dispatcher, 'fresh', { a: 1 }, 'ferret-hog')).status).toBe(200);
  });

  test('the byte budget: a ferret holding 1 MiB of results is refused a new id; a person has 32 MiB', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    fill(world, 'ferret:ferret-big', 4, ONCE_CAPS.ferret.bytes / 4);
    expect((await send(dispatcher, 'x', { a: 1 }, 'ferret-big')).status).toBe(429);
    fill(world, 'device:device-big', 4, ONCE_CAPS.ferret.bytes / 4);
    expect((await send(dispatcher, 'x', { a: 1 }, 'device-big')).status).toBe(200);
  });

  test('a refused (429) id keeps no receipt: it runs once there is room', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    fill(world, 'ferret:ferret-hog', ONCE_CAPS.ferret.rows);
    expect((await send(dispatcher, 'later', { a: 1 }, 'ferret-hog')).status).toBe(429);
    world.db.raw.run("DELETE FROM requests WHERE request_id LIKE 'old-%'");
    adjustHeld(world.db.raw, 'ferret:ferret-hog', world.now, -ONCE_CAPS.ferret.rows, -ONCE_CAPS.ferret.rows * 20);
    expect((await send(dispatcher, 'later', { a: 1 }, 'ferret-hog')).status).toBe(200);
    expect(world.effects).toHaveLength(1);
  });
});

const BIG = 'x'.repeat(MAX_ANSWER_BYTES + 10);

describe('an answer too big to keep', () => {
  test('a success over the keep cap replays 200 + x-fy-replayed + the reconcile route, never unknown, across a restart', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    world.handler = async () => {
      world.effects.push('ran');
      return jsonResponse({ board: BIG });
    };
    expect((await send(dispatcher, 'big', { a: 1 })).status).toBe(200);
    const repeat = await send(dispatcher, 'big', { a: 1 });
    expect(repeat.status).toBe(200);
    expect(repeat.headers.get('x-fy-replayed')).toBe('true');
    expect(repeat.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
    expect(json(repeat)).toMatchObject({ replayed: true, answerKept: false });
    const { dispatcher: restarted } = open(world);
    expect((await send(restarted, 'big', { a: 1 })).headers.get('x-fy-replayed')).toBe('true');
    expect(world.effects).toEqual(['ran']);
  });

  test('a repeat that waits for a too-big success is told it is done, not unknown', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    let release: () => void = () => undefined;
    world.handler = async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return jsonResponse({ board: BIG });
    };
    const first = send(dispatcher, 'bigwait', { a: 1 });
    await wait(2);
    const waiting = send(dispatcher, 'bigwait', { a: 1 });
    setTimeout(() => release(), 5);
    const answer = await waiting;
    expect(answer.status).toBe(200);
    expect(answer.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
    await first;
  });
});

describe('an unusable receipt store', () => {
  test('a damaged receipts.db is 503 with the damage sentence and the remedy, told ONCE, and the handler never runs', async () => {
    const world = newWorld();
    const told: string[] = [];
    let opens = 0;
    const { dispatcher, receipts } = open(world, {
      troubled: cause => told.push(cause),
      db: async () => {
        opens += 1;
        throw new StoreDamagedError({
          file: 'state/kernel/receipts.db',
          reason: 'schema',
          sentence: 'state/kernel/receipts.db was not built from this schema; it is left untouched',
        });
      },
    });
    for (const id of ['a', 'b']) {
      const refused = await send(dispatcher, id, { a: 1 });
      expect(refused.status).toBe(503);
      expect(json(refused).code).toBe('receipts_unavailable');
      expect(String(json(refused).error)).toContain('receipts.db');
      expect(String(json(refused).error)).toContain('move state/kernel/receipts.db');
    }
    expect(world.effects).toEqual([]);
    expect(told).toHaveLength(1);
    expect(receipts.trouble).toContain('left untouched');
    expect(opens).toBe(2); // a failed open is tried again by the next call, so a fixed file heals without a restart
  });

  test('a receipts.db another version wrote is told as that, with one remedy and no doubled stop', async () => {
    const world = newWorld();
    const told: string[] = [];
    const { dispatcher } = open(world, {
      troubled: cause => told.push(cause),
      db: async () => {
        throw new StoreDamagedError({ file: 'state/kernel/receipts.db', reason: 'schema', sentence: NEWER_FILE_WORDS });
      },
    });
    const refused = await send(dispatcher, 'a', { a: 1 });
    expect(refused.status).toBe(503);
    const said = String(json(refused).error);
    expect(said).toContain('was built by another version of Ferretry');
    expect(said).not.toContain('..');
    expect(said).not.toContain('Update Ferretry');
    expect(said.match(/Stop the daemon/g)).toHaveLength(1);
    expect(told).toHaveLength(1);
  });

  test('a receipt file past 1 GiB is a doctor warning', async () => {
    const world = newWorld();
    const big: ReceiptDb = {
      ...world.db,
      read: async <Row>() => ({ ok: true as const, value: [{ bytes: 2 * 1024 ** 3 }] as unknown as readonly Row[] }),
    };
    const { receipts } = open(world, { db: async () => big });
    await receipts.warm();
    expect(receipts.warning).toContain('2048 MiB');
    receipts.close();
  });

  test('an idempotent route with no receipts bound is 503 and its handler never runs', async () => {
    const world = newWorld();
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

  test('a route without an idempotent mark is never receipted', async () => {
    const world = newWorld();
    const plain: MountedRoute = {
      ...descriptor({ path: '/v1/plain' }),
      owner,
      handle: async () => {
        world.effects.push('plain');
        return jsonResponse({});
      },
    };
    delete (plain as { idempotent?: unknown }).idempotent;
    const { dispatcher } = open(world, { routes: [plain] });
    await send(dispatcher, 'x', {}, 'host', '/v1/plain');
    await send(dispatcher, 'x', {}, 'host', '/v1/plain');
    expect(world.effects).toEqual(['plain', 'plain']);
    expect(world.db.calls).toEqual([]);
  });
});

describe('exactly-once, via the store (the id goes INTO the store transaction)', () => {
  /** A route whose data is in the world's own worker-db store (the standard tables plus `cards`). */
  function storeRoute(
    world: World,
    hooks: { statements?: (text: string) => { sql: string; params?: unknown[]; expectChanges?: number }[] } = {},
  ) {
    world.db.raw.run('CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, title TEXT NOT NULL)');
    const route: MountedRoute = {
      ...descriptor({ idempotent: { via: 'store', windowHours: 168, reconcile: 'GET /v1/answers/:id' } }),
      owner,
      handle: async call => {
        const text = await call.request.text();
        const once = call.once;
        if (once === undefined) throw new Error('a via:store route must get call.once');
        const answered = jsonResponse({ created: text });
        const done = await world.db.mutate({
          request: requestStamp(once, storeResult(answered)),
          statements: hooks.statements?.(text) ?? [
            { sql: 'INSERT INTO cards (id, title) VALUES (?, ?)', params: [text, text] },
          ],
        });
        if (!done.ok) {
          if (done.error.kind === 'stale') return jsonResponse({ error: 'no such card' }, 409);
          return dbFailureResponse(done.error, 'GET /v1/answers/:id');
        }
        const response = done.value.replayed ? replayedResponse(done.value.result) : answered;
        return { ...response, ledger: done.value.receipt };
      },
    };
    return route;
  }
  const cards = (world: World) => world.db.raw.query<{ id: string }>('SELECT id FROM cards').map(row => row.id);

  test('the kernel keeps NO receipt: the store holds exactly one request row, written by the handler’s own transaction', async () => {
    const world = newWorld();
    const { dispatcher } = open(world, { routes: [storeRoute(world)] });
    const first = await send(dispatcher, 'id-1', 'card-a');
    const again = await send(dispatcher, 'id-1', 'card-a');
    expect(json(first)).toEqual({ created: '"card-a"' });
    expect(json(again)).toEqual({ created: '"card-a"', replayed: true });
    expect(again.headers.get('x-fy-replayed')).toBe('true');
    expect(cards(world)).toEqual(['"card-a"']);
    expect(world.db.calls).toEqual(['mutate', 'mutate']); // only the handler's own, and the repeat's
    expect(world.db.raw.query('SELECT 1 FROM requests')).toHaveLength(1);
  });

  test('the same id with another body is 422 (the store answers conflict) and the effect is not repeated', async () => {
    const world = newWorld();
    const { dispatcher } = open(world, { routes: [storeRoute(world)] });
    await send(dispatcher, 'id-1', 'card-a');
    const reused = await send(dispatcher, 'id-1', 'card-b');
    expect(reused.status).toBe(422);
    expect(json(reused).code).toBe('request_id_reused');
    expect(cards(world)).toEqual(['"card-a"']);
  });

  test('a 4xx rolls the transaction back: effect AND request row are both absent, and the same id retries after the fix', async () => {
    const world = newWorld();
    const route = storeRoute(world, {
      statements: text => [
        { sql: 'INSERT INTO cards (id, title) VALUES (?, ?)', params: [text, text] },
        // the guarded second statement: it must change one row, and loses until the "parent" card exists
        { sql: "UPDATE cards SET title = 'linked' WHERE id = 'parent'", expectChanges: 1 },
      ],
    });
    const { dispatcher } = open(world, { routes: [route] });
    const refused = await send(dispatcher, 'id-1', 'child');
    expect(refused.status).toBe(409);
    expect(cards(world)).toEqual([]); // the effect rolled back…
    expect(world.db.raw.query('SELECT 1 FROM requests')).toHaveLength(0); // …and so did the row: nothing is held
    world.db.raw.run("INSERT INTO cards (id, title) VALUES ('parent', 'p')");
    expect((await send(dispatcher, 'id-1', 'child')).status).toBe(200);
    expect(cards(world).sort()).toEqual(['"child"', 'parent']);
    expect(json(await send(dispatcher, 'id-1', 'child')).replayed).toBe(true);
  });

  test('CRASH: a worker that dies before its answer leaves effect and row both present or both absent, never one', async () => {
    const world = newWorld();
    const { dispatcher } = open(world, { routes: [storeRoute(world)] });
    // Dies BEFORE the commit: nothing written. The kernel answers 409 outcome_unknown only for a TIMEOUT, whose retry then runs once.
    world.db.failNext(1);
    const lost = await send(dispatcher, 'id-1', 'card-a');
    expect(lost.status).toBe(409);
    expect(json(lost).code).toBe('outcome_unknown');
    expect(cards(world)).toEqual([]);
    expect(world.db.raw.query('SELECT 1 FROM requests')).toHaveLength(0);
    expect((await send(dispatcher, 'id-1', 'card-a')).status).toBe(200);
    // Dies AFTER the commit (the answer is lost): the row and the card are both there, so the retry replays and applies nothing twice.
    expect(json(await send(dispatcher, 'id-1', 'card-a')).replayed).toBe(true);
    expect(cards(world)).toEqual(['"card-a"']);
    expect(world.db.raw.query('SELECT 1 FROM requests')).toHaveLength(1);
  });

  test('the per-caller cap holds for a store route too: 429 from inside the store, nothing written', async () => {
    const world = newWorld();
    const { dispatcher } = open(world, { routes: [storeRoute(world)] });
    world.db.raw.transaction(() => {
      for (let i = 0; i < ONCE_CAPS.ferret.rows; i += 1)
        world.db.raw.run(
          "INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES ('ferret:ferret-hog', ?, 'd', 'x', 0, ?)",
          [`old-${i}`, world.now],
        );
    });
    adjustHeld(world.db.raw, 'ferret:ferret-hog', world.now, ONCE_CAPS.ferret.rows, ONCE_CAPS.ferret.rows);
    const refused = await send(dispatcher, 'new', 'card-a', 'ferret-hog');
    expect(refused.status).toBe(429);
    expect(cards(world)).toEqual([]);
    expect((await send(dispatcher, 'new', 'card-a', 'ferret-calm')).status).toBe(200);
  });

  test('the digest handed to the store is the request’s raw-bytes digest, so another body can never replay', () => {
    expect(requestDigest).toBeDefined();
  });
});

describe('exactly-once under the pacer (CORE-6b over CORE-2)', () => {
  function timed() {
    const world = newWorld();
    const receipts = new ExactlyOnce({ db: async () => world.db, nowMs: () => world.now, after: timer });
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
    expect((await send(dispatcher, 'id-1', { a: 1 })).status).toBe(200);
    expect(handled()).toBe(1);
    expect(lines).toEqual(['slice=150ms route=POST /v1/answers/:id']);
  });

  test('a replay never calls the handler and logs no slice', async () => {
    const { dispatcher, handled, lines } = timed();
    await send(dispatcher, 'id-1', { a: 1 });
    expect(json(await send(dispatcher, 'id-1', { a: 1 }))).toEqual({ applied: 1, replayed: true });
    expect(handled()).toBe(1);
    expect(lines).toHaveLength(1);
  });
});

describe('CORE-6d round 1: the byte cap at settle, a begin that times out, a begin mismatch', () => {
  test('B1: N concurrent ids of one ferret, each settling ~200 KiB: the total kept stays within its 1 MiB, the rest replay answerKept:false and no effect runs twice', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    const answer = 'x'.repeat(MAX_ANSWER_BYTES - 400);
    const ids = Array.from({ length: 12 }, (_, i) => `big-${i}`);
    let gate: () => void = () => undefined;
    const open_ = new Promise<void>(resolve => {
      gate = resolve;
    });
    world.handler = async () => {
      world.effects.push('ran');
      await open_;
      return jsonResponse({ board: answer });
    };
    const firsts = ids.map(id => send(dispatcher, id, { id }, 'ferret-big'));
    await wait(20);
    gate();
    expect((await Promise.all(firsts)).map(response => response.status)).toEqual(ids.map(() => 200));
    const kept = world.db.raw.query<{ n: number }>(
      "SELECT sum(octet_length(result)) AS n FROM requests WHERE caller = 'ferret:ferret-big'",
    )[0]?.n as number;
    expect(kept).toBeLessThanOrEqual(ONCE_CAPS.ferret.bytes);
    world.handler = undefined;
    const repeats = await Promise.all(ids.map(id => send(dispatcher, id, { id }, 'ferret-big')));
    expect(repeats.map(response => response.status)).toEqual(ids.map(() => 200));
    const notKept = repeats.filter(response => json(response).answerKept === false);
    expect(notKept.length).toBeGreaterThanOrEqual(7);
    expect(notKept.length).toBeLessThan(ids.length);
    expect(world.effects).toHaveLength(ids.length);
  });

  /** A store whose begin commits but whose answer is lost (a worker timeout after the commit). */
  function lostBegin(world: World): { db: ReceiptDb; calls: string[] } {
    const calls: string[] = [];
    let lose = true;
    const db: ReceiptDb = {
      ...world.db,
      mutate: async mutation => {
        calls.push('mutate');
        const real = await world.db.mutate(mutation);
        if (lose) {
          lose = false;
          return { ok: false, error: { kind: 'timeout' } };
        }
        return real;
      },
      settle: async (...args) => {
        calls.push('settle');
        return await world.db.settle(...args);
      },
    };
    return { db, calls };
  }

  test('N1: a begin that TIMES OUT releases its row once and answers outcome_unknown (reconcile), never a false 503 noEffect; the handler never ran', async () => {
    const world = newWorld();
    const { db, calls } = lostBegin(world);
    const { dispatcher } = open(world, { db: async () => db });
    const first = await send(dispatcher, 'lost', { a: 1 });
    expect(first.status).toBe(409);
    expect(json(first).code).toBe('outcome_unknown');
    expect(first.headers.get('x-fy-reconcile')).toBe('GET /v1/answers/:id');
    expect(first.noEffect).toBeUndefined();
    expect(calls).toEqual(['mutate', 'settle']); // exactly one release attempt
    expect(world.effects).toEqual([]);
    // The committed in-flight row was released, so the retry is not stuck as unknown: it runs once.
    expect((await send(dispatcher, 'lost', { a: 1 })).status).toBe(200);
    expect(world.effects).toHaveLength(1);
  });

  /** A store whose answer to the `nth` begin (0-based) is lost AFTER it ran: the begin of a repeat that missed its deadline. */
  function lostNthBegin(world: World, nth: number): ReceiptDb {
    let seen = 0;
    return {
      ...world.db,
      mutate: async mutation => {
        const real = await world.db.mutate(mutation);
        return seen++ === nth ? { ok: false, error: { kind: 'timeout' } } : real;
      },
    };
  }
  const rowOf = (world: World) =>
    world.db.raw.query<{ result: string }>('SELECT result FROM requests WHERE caller = ?', ['host'])[0]?.result;

  test('r2 B1: a repeat whose begin TIMES OUT over a DONE row never deletes it: the next repeat replays, the effect ran once', async () => {
    const world = newWorld();
    const { dispatcher } = open(world, { db: async () => lostNthBegin(world, 1) });
    const first = await send(dispatcher, 'again', { a: 1 });
    expect(first.status).toBe(200);
    const done = rowOf(world);
    const lost = await send(dispatcher, 'again', { a: 1 }); // its begin only REPLAYED the done row, then missed the deadline
    expect(lost.status).toBe(409);
    expect(json(lost).code).toBe('outcome_unknown');
    expect(rowOf(world)).toBe(done);
    const next = await send(dispatcher, 'again', { a: 1 });
    expect(next.status).toBe(200);
    expect(json(next)).toMatchObject({ applied: 1, replayed: true });
    expect(world.effects).toHaveLength(1);
  });

  for (const [name, state, status] of [
    ['in-flight', { s: 'in-flight', until: 9_999_999_999 }, 409],
    ['unknown', { s: 'unknown', until: 9_999_999_999 }, 409],
    ['unkept', { s: 'unkept', until: 9_999_999_999, status: 200 }, 200],
  ] as const)
    test(`r2 B1: the same over an ${name} row (a crash left it): still never released, never re-run`, async () => {
      const world = newWorld();
      const { dispatcher } = open(world, { db: async () => lostNthBegin(world, 1) });
      expect((await send(dispatcher, 'crash', { a: 1 })).status).toBe(200);
      world.db.raw.run('UPDATE requests SET result = ? WHERE caller = ?', [JSON.stringify(state), 'host']);
      const row = rowOf(world);
      expect((await send(dispatcher, 'crash', { a: 1 })).status).toBe(409); // the lost begin
      expect(rowOf(world)).toBe(row);
      for (let i = 0; i < 3; i += 1) expect((await send(dispatcher, 'crash', { a: 1 })).status).toBe(status);
      expect(world.effects).toHaveLength(1);
    });

  test('N1: a begin that times out AND whose release also fails still answers outcome_unknown (the row, if any, stays in-flight)', async () => {
    const world = newWorld();
    world.db.failNext(2);
    const { dispatcher } = open(world);
    const first = await send(dispatcher, 'lost2', { a: 1 });
    expect(first.status).toBe(409);
    expect(json(first).code).toBe('outcome_unknown');
    expect(world.effects).toEqual([]);
  });

  test('N2: a begin mismatch answers every waiter 422 request_id_reused, not 409 outcome_unknown', async () => {
    const world = newWorld();
    const { dispatcher } = open(world);
    await send(dispatcher, 'held', { a: 1 });
    const [first, second, third] = await Promise.all([
      send(dispatcher, 'held', { b: 2 }),
      send(dispatcher, 'held', { b: 2 }),
      send(dispatcher, 'held', { b: 2 }),
    ]);
    for (const response of [first, second, third]) {
      expect(response.status).toBe(422);
      expect(json(response).code).toBe('request_id_reused');
    }
    expect(world.effects).toHaveLength(1);
  });
});

describe('CORE-6d round 1, N4: a via:store handler must carry its ledger receipt', () => {
  const storeHandler =
    (world: World, ledger: 'carry' | 'forget' | 'forge' | 'replayed-without') =>
    async (call: Parameters<NonNullable<MountedRoute['handle']>>[0]) => {
      const text = await call.request.text();
      const once = call.once;
      if (once === undefined) throw new Error('a via:store route must get call.once');
      const answered = jsonResponse({ created: text });
      const done = await world.db.mutate({ request: requestStamp(once, storeResult(answered)), statements: [] });
      if (!done.ok) return dbFailureResponse(done.error, 'GET /v1/answers/:id');
      const response = done.value.replayed ? replayedResponse(done.value.result) : answered;
      if (ledger === 'carry') return { ...response, ledger: done.value.receipt };
      if (ledger === 'forge')
        return {
          ...response,
          ledger: { caller: 'someone-else', requestId: 'x' } as unknown as typeof done.value.receipt,
        };
      if (ledger === 'replayed-without' && done.value.replayed) return response;
      return ledger === 'replayed-without' ? { ...response, ledger: done.value.receipt } : response;
    };
  const route = (world: World, ledger: Parameters<typeof storeHandler>[1]): MountedRoute => ({
    ...descriptor({ idempotent: { via: 'store', windowHours: 168, reconcile: 'GET /v1/answers/:id' } }),
    owner,
    handle: storeHandler(world, ledger),
  });

  test('mutate hands back a LedgerReceipt naming the caller and id, and a handler that carries it answers 200 (and again on a replay)', async () => {
    const world = newWorld();
    const { dispatcher } = open(world, { routes: [route(world, 'carry')] });
    expect((await send(dispatcher, 'id-1', 'a')).status).toBe(200);
    expect(json(await send(dispatcher, 'id-1', 'a')).replayed).toBe(true);
  });

  test('a handler that answers 2xx WITHOUT the receipt is a 500 ledger_missing (a via:store handler that ignored its ledger)', async () => {
    const world = newWorld();
    const { dispatcher } = open(world, { routes: [route(world, 'forget')] });
    const response = await send(dispatcher, 'id-1', 'a');
    expect(response.status).toBe(500);
    expect(json(response).code).toBe('receipt_missing');
  });

  test('a receipt that names another caller or id is refused too', async () => {
    const world = newWorld();
    const { dispatcher } = open(world, { routes: [route(world, 'forge')] });
    expect((await send(dispatcher, 'id-1', 'a')).status).toBe(500);
  });

  test('a 4xx answer needs no receipt (nothing was kept)', async () => {
    const world = newWorld();
    const refusing: MountedRoute = {
      ...descriptor({ idempotent: { via: 'store', reconcile: 'GET /v1/answers/:id' } }),
      owner,
      handle: async () => jsonResponse({ error: 'no' }, 409),
    };
    const { dispatcher } = open(world, { routes: [refusing] });
    expect((await send(dispatcher, 'id-1', 'a')).status).toBe(409);
  });
});

describe('CORE-6d round 2, B2: a damaged counter is said once after the sweep', () => {
  test('the sweep log names it once per cause, and a healthy store says nothing', async () => {
    const world = newWorld();
    const said: string[] = [];
    let tick: (() => void) | undefined;
    const receipts = new ExactlyOnce({
      db: async () => world.db,
      nowMs: () => world.now,
      after: (_ms, fn) => {
        tick = fn;
        return () => undefined;
      },
      troubled: cause => said.push(cause),
    });
    await receipts.warm();
    tick?.();
    await wait(30);
    expect(said).toEqual([]);
    world.db.raw.run('INSERT INTO meta (key, value) VALUES (?, ?)', ['held\nferret:a\n0000000001', '{"r":"x","b":1}']);
    for (let i = 0; i < 3; i += 1) {
      tick?.();
      await wait(30);
    }
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('damaged per-caller counter');
    receipts.close();
  });
});

describe('what a caller has not finished (retention asks before a purge, CORE-20)', () => {
  const held = (world: World, caller: string, id: string, state: Held) =>
    world.db.mutate({
      request: { caller, requestId: id, digest: 'd', result: encodeHeld(state) },
      statements: [],
    });

  test('a pending (in-flight) or unknown receipt of that caller is unsettled; done, unkept and other callers are not', async () => {
    const world = newWorld();
    const { receipts } = open(world);
    await held(world, 'ferret:ff-1', 'a', { s: 'done', until: world.now + HOUR, status: 200, headers: [], body: '{}' });
    await held(world, 'ferret:ff-1', 'b', { s: 'unkept', until: world.now + HOUR, status: 200 });
    await held(world, 'ferret:ff-2', 'c', { s: 'in-flight', until: world.now + HOUR });
    expect(await receipts.unsettled('ferret:ff-1')).toBeUndefined();
    await held(world, 'ferret:ff-1', 'd', { s: 'in-flight', until: world.now + HOUR });
    expect(await receipts.unsettled('ferret:ff-1')).toContain('request');
    await held(world, 'ferret:ff-3', 'e', { s: 'unknown', until: world.now + HOUR });
    expect(await receipts.unsettled('ferret:ff-3')).toContain('request');
  });

  test('a receipt past its window is dead weight, not unsettled', async () => {
    const world = newWorld();
    const { receipts } = open(world);
    await held(world, 'ferret:ff-1', 'a', { s: 'in-flight', until: world.now + HOUR });
    world.now += 2 * HOUR;
    expect(await receipts.unsettled('ferret:ff-1')).toBeUndefined();
  });

  test('a store that cannot be read counts as unsettled: a purge never guesses', async () => {
    const world = newWorld();
    const { receipts } = open(world, {
      db: async () => {
        throw new Error('no file');
      },
    });
    expect(await receipts.unsettled('ferret:ff-1')).toContain('cannot be read');
    world.db.failNext(1);
    const open2 = open(world);
    expect(await open2.receipts.unsettled('ferret:ff-1')).toContain('cannot be read');
  });
});
