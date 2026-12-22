/**
 * THE HELD READ: a polled route costs a `304` when nothing changed. The body a read last answered is held with its etag
 * and sent back as `If-None-Match`; a `304` keeps the held body, a `200` replaces it.
 */
import { describe, expect, it } from 'bun:test';
import {
  HELD_READ_LIMIT,
  heldRead,
  memoryHeldStore,
  peekHeld,
  type HeldReadClient,
} from '../../../manifest/held-reads.ts';
import type { HeldStore, PluginConditionalAnswer, PluginConditionalInit } from '../../../manifest/implement.ts';

/** A client whose daemon holds one document at a time and names it by a counter, as a file's identity moves. */
function daemon() {
  const asked: Array<{ route: string; params: Record<string, string>; init: PluginConditionalInit | undefined }> = [];
  const state = { version: 1, tagged: true, calls: 0 };
  const client: HeldReadClient = {
    call: (async () => {
      state.calls += 1;
      return { v: state.version };
    }) as HeldReadClient['call'],
    async conditional(route, params, init): Promise<PluginConditionalAnswer> {
      asked.push({ route, params: { ...params }, init });
      const etag = `"v${String(state.version)}"`;
      if (init?.ifNoneMatch === etag) return { status: 304, etag };
      const body = { v: state.version, query: init?.query };
      return state.tagged ? { status: 200, etag, body } : { status: 200, body };
    },
  };
  return { client, state, asked };
}

describe('heldRead', () => {
  it('sends no validator the first time, then the etag it holds; a 304 keeps the held body', async () => {
    const { client, asked } = daemon();
    const first = await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' } });
    expect(first).toEqual({ body: { v: 1, query: undefined }, unchanged: false });

    const second = await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' } });

    expect(asked.map(each => each.init?.ifNoneMatch)).toEqual([undefined, '"v1"']);
    expect(second.unchanged).toBe(true);
    // The very object, so a caller can keep what it made of it.
    expect(second.body).toBe(first.body);
  });

  it('a 200 replaces the held body, and the next read sends the new etag', async () => {
    const { client, state, asked } = daemon();
    const first = await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' } });
    state.version = 2;

    const changed = await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' } });

    expect(changed.unchanged).toBe(false);
    expect(changed.body).not.toBe(first.body);
    expect(changed.body).toMatchObject({ v: 2 });
    expect((await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' } })).unchanged).toBe(true);
    expect(asked.map(each => each.init?.ifNoneMatch)).toEqual([undefined, '"v1"', '"v2"']);
  });

  it('holds each route, parameters, query and header set apart', async () => {
    const { client, asked } = daemon();
    await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' } });
    await heldRead(client, 'GET /v1/x/:id', { params: { id: 'b' } });
    await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' }, query: { limit: '1' } });
    await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' }, headers: { 'x-fy-agenda-channel': '2' } });
    await heldRead(client, 'GET /v1/y', {});
    // None of these held anything for the others.
    expect(asked.map(each => each.init?.ifNoneMatch)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    // The same query given in another order is the same read.
    await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' }, query: { a: '1', b: '2' } });
    await heldRead(client, 'GET /v1/x/:id', { params: { id: 'a' }, query: { b: '2', a: '1' } });
    expect(asked.at(-1)?.init?.ifNoneMatch).toBe('"v1"');
    expect(asked.at(-1)?.init?.query).toEqual({ b: '2', a: '1' });
  });

  it('holds nothing for an answer that named no etag, and reads it whole every time', async () => {
    const { client, state, asked } = daemon();
    state.tagged = false;
    await heldRead(client, 'GET /v1/x');
    await heldRead(client, 'GET /v1/x');
    expect(asked.map(each => each.init?.ifNoneMatch)).toEqual([undefined, undefined]);
  });

  it('forgets a held body once a later answer names no etag', async () => {
    const { client, state, asked } = daemon();
    await heldRead(client, 'GET /v1/x');
    state.tagged = false;
    state.version = 2;
    await heldRead(client, 'GET /v1/x');
    await heldRead(client, 'GET /v1/x');
    expect(asked.map(each => each.init?.ifNoneMatch)).toEqual([undefined, '"v1"', undefined]);
  });

  it('keeps a bounded memory, oldest first, and re-reads whole what it forgot', async () => {
    const { client, asked } = daemon();
    for (let at = 0; at <= HELD_READ_LIMIT; at += 1)
      await heldRead(client, 'GET /v1/x/:id', { params: { id: String(at) } });
    asked.length = 0;
    await heldRead(client, 'GET /v1/x/:id', { params: { id: '0' } });
    await heldRead(client, 'GET /v1/x/:id', { params: { id: String(HELD_READ_LIMIT) } });
    expect(asked.map(each => each.init?.ifNoneMatch)).toEqual([undefined, '"v1"']);
  });

  it('a read just served is the last to be forgotten', async () => {
    const { client, asked } = daemon();
    for (let at = 0; at < HELD_READ_LIMIT; at += 1)
      await heldRead(client, 'GET /v1/x/:id', { params: { id: String(at) } });
    await heldRead(client, 'GET /v1/x/:id', { params: { id: '0' } }); // a 304: 0 is now the newest
    await heldRead(client, 'GET /v1/x/:id', { params: { id: 'extra' } }); // pushes the oldest (1) out
    asked.length = 0;
    await heldRead(client, 'GET /v1/x/:id', { params: { id: '0' } });
    await heldRead(client, 'GET /v1/x/:id', { params: { id: '1' } });
    expect(asked.map(each => each.init?.ifNoneMatch)).toEqual(['"v1"', undefined]);
  });

  it('refuses a 304 to a read that sent no validator: it has no body to stand for', async () => {
    const client: HeldReadClient = {
      call: (async () => ({})) as HeldReadClient['call'],
      conditional: async () => ({ status: 304, etag: '"x"' }),
    };
    await expect(heldRead(client, 'GET /v1/x')).rejects.toThrow('304 Not Modified to a read that sent no validator');
  });

  it('carries quiet and the abort signal to the request, and to the plain call of a client with no conditional read, and they are not part of the key', async () => {
    const { client, asked } = daemon();
    const controller = new AbortController();
    await heldRead(client, 'GET /v1/x', { quiet: true, signal: controller.signal });
    // The same read asked again by a caller with no signal and no quiet is the SAME held read: it sends the tag.
    await heldRead(client, 'GET /v1/x', {});
    expect(asked[0]?.init).toMatchObject({ quiet: true, signal: controller.signal });
    expect(asked[1]?.init?.ifNoneMatch).toBe('"v1"');
    expect(asked[1]?.init?.quiet).toBeUndefined();
    const calls: unknown[] = [];
    const plain: HeldReadClient = {
      call: (async (_route: string, init: unknown) => {
        calls.push(init);
        return {};
      }) as HeldReadClient['call'],
    };
    await heldRead(plain, 'GET /v1/x', { quiet: true, signal: controller.signal });
    expect(calls).toEqual([{ quiet: true, signal: controller.signal }]);
  });

  it('a caller that passes neither quiet nor a signal sends exactly what it always did: no such key reaches the request', async () => {
    const { client, asked } = daemon();
    await heldRead(client, 'GET /v1/x', { query: { a: '1' } });
    await heldRead(client, 'GET /v1/x', { query: { a: '1' } });
    for (const each of asked) {
      expect(Object.keys(each.init ?? {})).not.toContain('quiet');
      expect(Object.keys(each.init ?? {})).not.toContain('signal');
    }
    const calls: unknown[] = [];
    const plain: HeldReadClient = {
      call: (async (_route: string, init: unknown) => {
        calls.push(init);
        return {};
      }) as HeldReadClient['call'],
    };
    await heldRead(plain, 'GET /v1/x', {});
    expect(calls).toEqual([{}]);
  });

  it('reads through call, whole, from a client with no conditional read', async () => {
    const calls: unknown[] = [];
    const client: HeldReadClient = {
      call: (async (route: string, init: unknown) => {
        calls.push([route, init]);
        return { whole: true };
      }) as HeldReadClient['call'],
    };
    expect(
      await heldRead(client, 'GET /v1/x/:id', {
        params: { id: 'a' },
        query: { q: '1' },
        headers: { 'x-fy-agenda-channel': '2' },
      }),
    ).toEqual({
      body: { whole: true },
      unchanged: false,
    });
    expect(calls).toEqual([
      ['GET /v1/x/:id', { params: { id: 'a' }, query: { q: '1' }, headers: { 'x-fy-agenda-channel': '2' } }],
    ]);
    await heldRead(client, 'GET /v1/x');
    expect(calls.at(-1)).toEqual(['GET /v1/x', {}]);
  });

  it('lets a failure of the read through, holding what it held', async () => {
    const { client, state } = daemon();
    await heldRead(client, 'GET /v1/x');
    const failing: HeldReadClient = {
      call: client.call,
      conditional: async () => {
        throw new Error('carrier outage');
      },
    };
    await expect(heldRead(failing, 'GET /v1/x')).rejects.toThrow('carrier outage');
    state.version = 1;
    expect((await heldRead(client, 'GET /v1/x')).unchanged).toBe(true);
  });
});

/** A device store that is a Map by another name: what a persistent store keeps, and what a NEW client finds there. */
function deviceStore(now: () => number = () => 1_000) {
  const rows = new Map<string, { etag: string; body: unknown; savedAt: number }>();
  const touched: string[] = [];
  const store: HeldStore = {
    async get(key) {
      return rows.get(key);
    },
    async put(key, held) {
      touched.push(key);
      rows.set(key, { ...held, savedAt: now() });
    },
    async drop(key) {
      rows.delete(key);
    },
    async wipe() {
      rows.clear();
    },
  };
  return { store, rows, touched };
}

describe('heldRead over a device store', () => {
  it('a NEW client over the same store sends the etag the first one held, and a 304 keeps the stored body', async () => {
    const { store } = deviceStore();
    const first = daemon();
    await heldRead({ ...first.client, heldStore: store, keeps: () => true }, 'GET /v1/x');

    const second = daemon();
    const reopened = await heldRead({ ...second.client, heldStore: store, keeps: () => true }, 'GET /v1/x');

    expect(second.asked.map(each => each.init?.ifNoneMatch)).toEqual(['"v1"']);
    expect(reopened).toEqual({ body: { v: 1, query: undefined }, unchanged: true });
  });

  it('a route that is not kept never reaches the store, and is held in memory for this client alone', async () => {
    const { store, touched } = deviceStore();
    const { client, asked } = daemon();
    const held = { ...client, heldStore: store, keeps: (route: string) => route === 'GET /v1/kept' };

    await heldRead(held, 'GET /v1/secret');
    await heldRead(held, 'GET /v1/secret');
    await heldRead(held, 'GET /v1/kept');

    expect(asked.map(each => each.init?.ifNoneMatch)).toEqual([undefined, '"v1"', undefined]);
    expect(touched).toHaveLength(1); // the kept route's 200 alone; the secret route's two answers never arrived
    expect(touched.every(key => key.includes('/v1/kept'))).toBe(true);
    // A second client over the same store finds nothing of the unkept route.
    const other = daemon();
    await heldRead({ ...other.client, heldStore: store, keeps: () => true }, 'GET /v1/secret');
    expect(other.asked[0]?.init?.ifNoneMatch).toBeUndefined();
  });

  it('a client that names a store but no keeps() persists nothing', async () => {
    const { store, rows } = deviceStore();
    const { client } = daemon();
    await heldRead({ ...client, heldStore: store }, 'GET /v1/x');
    expect(rows.size).toBe(0);
  });

  it('a 304 refreshes the stored copy, so "as of" names the last time the daemon confirmed it', async () => {
    let clock = 1_000;
    const { store, rows } = deviceStore(() => clock);
    const { client } = daemon();
    const held = { ...client, heldStore: store, keeps: () => true };
    await heldRead(held, 'GET /v1/x');
    clock = 9_000;
    await heldRead(held, 'GET /v1/x');
    expect([...rows.values()].map(each => each.savedAt)).toEqual([9_000]);
  });

  it('a 200 that names no etag drops the stored copy', async () => {
    const { store, rows } = deviceStore();
    const { client, state } = daemon();
    const held = { ...client, heldStore: store, keeps: () => true };
    await heldRead(held, 'GET /v1/x');
    expect(rows.size).toBe(1);
    state.tagged = false;
    state.version = 2;
    await heldRead(held, 'GET /v1/x');
    expect(rows.size).toBe(0);
  });

  it('a 304 after the stored copy was wiped throws: there is no body to stand for', async () => {
    const { store } = deviceStore();
    const { client } = daemon();
    const held: HeldReadClient = { ...client, heldStore: store, keeps: () => true };
    await heldRead(held, 'GET /v1/x');
    await store.wipe(); // the person unpaired
    const lying: HeldReadClient = { ...held, conditional: async () => ({ status: 304, etag: '"v1"' }) };
    await expect(heldRead(lying, 'GET /v1/x')).rejects.toThrow('304 Not Modified to a read that sent no validator');
  });

  it('a store that fails costs nothing: the read is answered whole and nothing is lost', async () => {
    const broken: HeldStore = {
      get: async () => Promise.reject(new Error('IndexedDB closed')),
      put: async () => Promise.reject(new Error('quota')),
      drop: async () => Promise.reject(new Error('IndexedDB closed')),
      wipe: async () => undefined,
    };
    const { client } = daemon();
    const held: HeldReadClient = { ...client, heldStore: broken, keeps: () => true };
    expect(await heldRead(held, 'GET /v1/x')).toEqual({ body: { v: 1, query: undefined }, unchanged: false });
    expect(await peekHeld(held, 'GET /v1/x')).toBeUndefined();
  });

  it('a store that throws SYNCHRONOUSLY (a closing IndexedDB) costs nothing either', async () => {
    const boom = (): never => {
      throw new Error('InvalidStateError: the database connection is closing');
    };
    const closing: HeldStore = { get: boom, put: boom, drop: boom, wipe: async () => undefined };
    const { client } = daemon();
    const held: HeldReadClient = { ...client, heldStore: closing, keeps: () => true };
    expect(await heldRead(held, 'GET /v1/x')).toEqual({ body: { v: 1, query: undefined }, unchanged: false });
    expect(await peekHeld(held, 'GET /v1/x')).toBeUndefined();
  });
});

describe('peekHeld', () => {
  it('answers the stored body and when it was saved, without asking the daemon', async () => {
    const { store } = deviceStore(() => 4_200);
    const first = daemon();
    await heldRead({ ...first.client, heldStore: store, keeps: () => true }, 'GET /v1/x/:id', { params: { id: 'a' } });

    const reopened = daemon();
    const peeked = await peekHeld({ ...reopened.client, heldStore: store, keeps: () => true }, 'GET /v1/x/:id', {
      params: { id: 'a' },
    });

    expect(peeked).toEqual({ body: { v: 1, query: undefined }, savedAt: 4_200 });
    expect(reopened.asked).toEqual([]);
    expect(reopened.state.calls).toBe(0);
  });

  it('answers nothing for a read never held, another query, or another set of parameters', async () => {
    const { store } = deviceStore();
    const { client } = daemon();
    const held = { ...client, heldStore: store, keeps: () => true };
    await heldRead(held, 'GET /v1/x/:id', { params: { id: 'a' } });
    expect(await peekHeld(held, 'GET /v1/x/:id', { params: { id: 'b' } })).toBeUndefined();
    expect(await peekHeld(held, 'GET /v1/x/:id', { params: { id: 'a' }, query: { limit: '1' } })).toBeUndefined();
    expect(await peekHeld(held, 'GET /v1/y')).toBeUndefined();
  });

  it('answers a memory-held read of a route that is not kept, for this client only', async () => {
    const { store } = deviceStore();
    const { client } = daemon();
    const held = { ...client, heldStore: store, keeps: () => false };
    await heldRead(held, 'GET /v1/x');
    expect(await peekHeld(held, 'GET /v1/x')).toMatchObject({ body: { v: 1 } });
    expect(await peekHeld({ ...daemon().client, heldStore: store, keeps: () => false }, 'GET /v1/x')).toBeUndefined();
  });

  it('answers nothing from a client with no conditional read: it holds nothing', async () => {
    const client: HeldReadClient = { call: (async () => ({})) as HeldReadClient['call'] };
    await heldRead(client, 'GET /v1/x');
    expect(await peekHeld(client, 'GET /v1/x')).toBeUndefined();
  });
});

describe('memoryHeldStore', () => {
  it('stamps savedAt from its clock, forgets the oldest past its limit, and wipes', async () => {
    let clock = 10;
    const store = memoryHeldStore({ now: () => clock, limit: 2 });
    await store.put('a', { etag: '"1"', body: 1 });
    clock = 20;
    await store.put('b', { etag: '"2"', body: 2 });
    expect(await store.get('a')).toEqual({ etag: '"1"', body: 1, savedAt: 10 }); // a is now the newest
    await store.put('c', { etag: '"3"', body: 3 });
    expect(await store.get('b')).toBeUndefined();
    expect((await store.get('a'))?.body).toBe(1);
    await store.drop('a');
    expect(await store.get('a')).toBeUndefined();
    await store.wipe();
    expect(await store.get('c')).toBeUndefined();
  });
});

describe('memoryHeldStore byte cap', () => {
  it('evicts the least recently used rows until the held bodies are under 4 MiB', async () => {
    const store = memoryHeldStore();
    const megabyte = 'x'.repeat(1024 * 1024 - 2); // JSON quotes make it exactly 1 MiB
    for (const key of ['a', 'b', 'c', 'd']) await store.put(key, { etag: '"1"', body: megabyte });
    expect(await store.get('a')).toBeDefined(); // four MiB exactly is under the cap; a is now the newest
    await store.put('e', { etag: '"1"', body: megabyte }); // five MiB: evict the oldest, b
    expect(await store.get('b')).toBeUndefined();
    expect(await store.get('a')).toBeDefined();
    expect(await store.get('e')).toBeDefined();
  });

  it('refuses a body over the cap before evicting anything: the other held rows survive', async () => {
    const store = memoryHeldStore();
    const megabyte = 'x'.repeat(1024 * 1024 - 2);
    for (const key of ['a', 'b', 'c']) await store.put(key, { etag: '"1"', body: megabyte });
    await store.put('big', { etag: '"1"', body: 'x'.repeat(5 * 1024 * 1024) });
    expect(await store.get('a')).toBeDefined();
    expect(await store.get('b')).toBeDefined();
    expect(await store.get('c')).toBeDefined();
    expect(await store.get('big')).toBeUndefined();
  });

  it('a put of the same body object does not measure it again (the 304 path)', async () => {
    const store = memoryHeldStore();
    const body = { rows: ['x'.repeat(1024)] };
    await store.put('a', { etag: '"1"', body });
    const original = JSON.stringify;
    let measured = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      measured += 1;
      return original(...args);
    }) as typeof JSON.stringify;
    try {
      const held = await store.get('a');
      await store.put('a', { etag: '"1"', body: held?.body });
    } finally {
      JSON.stringify = original;
    }
    expect(measured).toBe(0);
    expect(await store.get('a')).toMatchObject({ etag: '"1"', body });
  });
});

describe('a grant refusal drops what the device holds', () => {
  const refusal = (code: string, status = 403): Error => Object.assign(new Error(code), { status, code });
  /** A client that held one body, then answers every later read with `failure`. */
  const refusing = async (failure: Error) => {
    const { client } = daemon();
    const store = memoryHeldStore();
    const held = { ...client, heldStore: store, keeps: () => true };
    await heldRead(held, 'GET /v1/x');
    expect(await peekHeld(held, 'GET /v1/x')).toMatchObject({ body: { v: 1 } });
    const refused: HeldReadClient = {
      ...held,
      conditional: async () => {
        throw failure;
      },
    };
    return { held, refused };
  };

  it('drops the held body on a 403 grant_not_granted, rethrows it, and the next peek is a miss', async () => {
    const { held, refused } = await refusing(refusal('grant_not_granted'));
    await expect(heldRead(refused, 'GET /v1/x')).rejects.toThrow('grant_not_granted');
    expect(await peekHeld(held, 'GET /v1/x')).toBeUndefined();
  });

  for (const code of ['grant_step_up_required', 'unlock_required'])
    it(`keeps the held body on ${code}: the device is owed a prompt, not a wipe`, async () => {
      const { held, refused } = await refusing(refusal(code));
      await expect(heldRead(refused, 'GET /v1/x')).rejects.toThrow(code);
      expect(await peekHeld(held, 'GET /v1/x')).toMatchObject({ body: { v: 1 } });
    });

  it('keeps the held body on a failure that is not a grant refusal', async () => {
    const { held, refused } = await refusing(refusal('http_500', 500));
    await expect(heldRead(refused, 'GET /v1/x')).rejects.toThrow('http_500');
    expect(await peekHeld(held, 'GET /v1/x')).toMatchObject({ body: { v: 1 } });
    const plain = { ...refused, conditional: async () => Promise.reject(new Error('unreachable')) };
    await expect(heldRead(plain, 'GET /v1/x')).rejects.toThrow('unreachable');
    expect(await peekHeld(held, 'GET /v1/x')).toMatchObject({ body: { v: 1 } });
  });
});
