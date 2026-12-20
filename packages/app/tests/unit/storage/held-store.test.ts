/**
 * THE DEVICE'S SEALED HELD STORE: a read VERIFIES (any page on the origin can write IndexedDB), a wipe leaves nothing and
 * refuses the writes of reads that began before it, a cap evicts the oldest-saved rows, and a 304 only moves the clock.
 * Over the memory backing: the IndexedDB backing carries no rule of its own beyond `evictions`, tested here too.
 */
import { describe, expect, test } from 'bun:test';
import { heldRead, peekHeld } from '@ferretry/kernel/manifest';
import { bindingOf, newHeldKey, rowIdOf, seal } from '../../../src/storage/held-crypto.ts';
import {
  DeviceHeldStore,
  type HeldCap,
  type HeldMeta,
  HeldStores,
  evictions,
} from '../../../src/storage/held-store.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';

const DAEMON = 'daemon-a';
const READ = '["GET /v1/ferrets/:ferretId/sends",[["ferretId","f1"]],[],[]]';

function world(options: { cap?: HeldCap } = {}) {
  const backing = new MemoryHeldBacking();
  const clock = { now: 1_000_000 };
  const store = new DeviceHeldStore(DAEMON, backing, {
    now: () => clock.now,
    ...(options.cap ? { cap: options.cap } : {}),
  });
  return { backing, clock, store };
}

/** What the caller does for one read: ask the store (as `heldRead` does), then save the daemon's answer. */
async function saved(store: DeviceHeldStore, key: string, etag: string, body: unknown): Promise<void> {
  await store.get(key);
  await store.put(key, { etag, body });
}

describe('DeviceHeldStore: seals and opens', () => {
  test('a saved read opens again, with the moment it was saved', async () => {
    const { store, clock } = world();
    await saved(store, READ, '"e1"', { rows: ['one', 'two'] });
    clock.now += 5_000;
    expect(await store.get(READ)).toEqual({ etag: '"e1"', body: { rows: ['one', 'two'] }, savedAt: 1_000_000 });
  });

  test('a read never saved is absent, and so is one after drop', async () => {
    const { store } = world();
    expect(await store.get(READ)).toBeUndefined();
    await saved(store, READ, '"e1"', 'x');
    await store.drop(READ);
    expect(await store.get(READ)).toBeUndefined();
  });

  test('a row at rest has neither the body nor the route in the clear (the daemon id is the one name it indexes by)', async () => {
    const { store, backing } = world();
    await saved(store, READ, '"e1"', { secretish: 'PLAINTEXT-MARKER-1234' });
    const id = await rowIdOf(bindingOf(DAEMON, READ));
    const held = backing.peek(id);
    if (held === undefined) throw new Error('nothing was written');
    const dump =
      JSON.stringify([id, [...backing.rowIds()], held.meta]) +
      new TextDecoder().decode((held.row as { data: ArrayBuffer }).data);
    expect(dump).not.toContain('PLAINTEXT-MARKER-1234');
    expect(dump).not.toContain('ferretId');
  });

  test('a body that cannot be JSON is not held, and the older copy of that read goes', async () => {
    const { store } = world();
    await saved(store, READ, '"e1"', 'old');
    await saved(store, READ, '"e2"', undefined);
    expect(await store.get(READ)).toBeUndefined();
  });
});

describe('DeviceHeldStore: a read verifies and never trusts', () => {
  async function stored() {
    const w = world();
    await saved(w.store, READ, '"e1"', 'honest');
    const id = await rowIdOf(bindingOf(DAEMON, READ));
    const held = w.backing.peek(id);
    if (held === undefined) throw new Error('nothing was written');
    return {
      ...w,
      id,
      row: held.row as { format: number; daemonId: string; iv: Uint8Array; data: ArrayBuffer },
      meta: held.meta,
    };
  }

  test('flipped ciphertext is a miss and the row is dropped', async () => {
    const { store, backing, id, row, meta } = await stored();
    const data = new Uint8Array(row.data.slice(0));
    data[0] = (data[0] ?? 0) ^ 1;
    backing.forge(id, { ...row, data: data.buffer }, meta);
    expect(await store.get(READ)).toBeUndefined();
    expect(backing.peek(id)).toBeUndefined();
  });

  test("a row copied onto another read's id does not open", async () => {
    const { store, backing, row, meta } = await stored();
    const other = '["GET /v1/ferrets/:ferretId/sends",[["ferretId","f2"]],[],[]]';
    const otherId = await rowIdOf(bindingOf(DAEMON, other));
    backing.forge(otherId, row, meta);
    expect(await store.get(other)).toBeUndefined();
    expect(backing.peek(otherId)).toBeUndefined();
  });

  test("another daemon's row under this daemon's id does not open", async () => {
    const { backing, clock } = world();
    const theirs = new DeviceHeldStore('daemon-b', backing, { now: () => clock.now });
    await saved(theirs, READ, '"e1"', 'machine B only');
    const theirId = await rowIdOf(bindingOf('daemon-b', READ));
    const ourId = await rowIdOf(bindingOf(DAEMON, READ));
    const held = backing.peek(theirId);
    if (held === undefined) throw new Error('nothing was written');
    const ours = new DeviceHeldStore(DAEMON, backing, { now: () => clock.now });
    await ours.get(READ); // gives this daemon its own (absent) standing; no key yet
    await saved(ours, '["other"]', '"x"', 1); // so this daemon has a key of its own
    backing.forge(ourId, held.row, held.meta);
    expect(await ours.get(READ)).toBeUndefined();
  });

  test('another format, another daemon id inside, a short iv or no data are each a miss', async () => {
    const { store, backing, id, row, meta } = await stored();
    for (const forged of [
      { ...row, format: 2 },
      { ...row, daemonId: 'daemon-b' },
      { ...row, iv: new Uint8Array(3) },
      { ...row, data: 'not bytes' },
      { ...row, data: undefined },
      null,
      'a string',
    ]) {
      backing.forge(id, forged, meta);
      expect(await store.get(READ)).toBeUndefined();
      expect(backing.peek(id)).toBeUndefined();
    }
  });

  test('a row sealed under the right key and binding but with the wrong shape is a miss', async () => {
    const { store, backing, id, meta } = await stored();
    const key = await backing.key(DAEMON);
    if (key === undefined) throw new Error('no key');
    for (const plain of ['not json', '{"body":1}', '{"etag":7,"body":1}', 'null']) {
      const sealed = await seal(key, plain, bindingOf(DAEMON, READ));
      backing.forge(id, { format: 1, daemonId: DAEMON, iv: sealed.iv, data: sealed.data }, meta);
      expect(await store.get(READ)).toBeUndefined();
    }
  });

  test('a row sealed under a key this device does not hold (a page wrote it) is a miss', async () => {
    const { store, backing, id, meta } = await stored();
    const foreign = await newHeldKey();
    const sealed = await seal(foreign, JSON.stringify({ etag: '"forged"', body: 'planted' }), bindingOf(DAEMON, READ));
    backing.forge(id, { format: 1, daemonId: DAEMON, iv: sealed.iv, data: sealed.data }, meta);
    expect(await store.get(READ)).toBeUndefined();
  });

  test('a saved-at in the future reads as now, and a missing one as now', async () => {
    const { store, backing, id, row, clock } = await stored();
    backing.forge(id, row, { id, daemonId: DAEMON, savedAt: clock.now + 9_999_999, bytes: 1 });
    expect((await store.get(READ))?.savedAt).toBe(clock.now);
    backing.forge(id, row, { nonsense: true });
    expect((await store.get(READ))?.savedAt).toBe(clock.now);
  });
});

describe('DeviceHeldStore: the key row is not trusted either', () => {
  const extractableKey = (): Promise<CryptoKey> =>
    crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);

  async function stored() {
    const w = world();
    await saved(w.store, READ, '"e1"', 'honest');
    const id = await rowIdOf(bindingOf(DAEMON, READ));
    const held = w.backing.peek(id);
    if (held === undefined) throw new Error('nothing was written');
    return { ...w, id, meta: held.meta };
  }

  test("a page's own extractable key in the key row: its planted row is not drawn and the store is wiped", async () => {
    const { store, backing, id, meta } = await stored();
    const attacker = await extractableKey();
    backing.forgeKey(DAEMON, attacker);
    const sealed = await seal(attacker, JSON.stringify({ etag: '"forged"', body: 'planted' }), bindingOf(DAEMON, READ));
    backing.forge(id, { format: 1, daemonId: DAEMON, iv: sealed.iv, data: sealed.data }, meta);
    expect(await store.get(READ)).toBeUndefined();
    expect(backing.size()).toBe(0); // rows and key are gone
  });

  test('after the swap is found, the next save makes a new non-extractable key and seals under it', async () => {
    const { store, backing } = await stored();
    const attacker = await extractableKey();
    backing.forgeKey(DAEMON, attacker);
    await saved(store, READ, '"e2"', 'after'); // the swapped key is found: wiped, this answer is not held
    await saved(store, READ, '"e3"', 'later');
    const key = await backing.key(DAEMON);
    expect(key).toBeDefined();
    expect(key).not.toBe(attacker);
    expect(key?.extractable).toBe(false);
    expect(key?.algorithm.name).toBe('AES-GCM');
    expect((await store.get(READ))?.body).toBe('later');
  });

  test('a key with the wrong usages or algorithm is not trusted', async () => {
    const { store, backing } = await stored();
    const encryptOnly = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    backing.forgeKey(DAEMON, encryptOnly);
    expect(await store.get(READ)).toBeUndefined();
    expect(backing.size()).toBe(0);
    const hmac = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    backing.forgeKey(DAEMON, hmac);
    expect(await store.get(READ)).toBeUndefined();
    expect(backing.size()).toBe(0);
  });
});

describe('DeviceHeldStore: wipe', () => {
  test('deletes the rows and the key, and a read after it finds nothing', async () => {
    const { store, backing } = world();
    await saved(store, READ, '"e1"', 'one');
    await saved(store, '["b"]', '"e2"', 'two');
    expect(backing.size()).toBeGreaterThan(0);
    await store.wipe();
    expect(backing.size()).toBe(0);
    expect(await store.get(READ)).toBeUndefined();
  });

  test('refuses a put whose get came before it: an in-flight read cannot write itself back', async () => {
    const { store, backing } = world();
    await store.get(READ); // the read begins
    await store.wipe(); // the machine is unpaired meanwhile
    await store.put(READ, { etag: '"e1"', body: 'late' });
    expect(backing.size()).toBe(0);
  });

  test('refuses a put with no get at all', async () => {
    const { store, backing } = world();
    await store.put(READ, { etag: '"e1"', body: 'orphan' });
    expect(backing.size()).toBe(0);
  });

  test('refuses a put whose seal was still running when the wipe began', async () => {
    const { store, backing } = world();
    await store.get(READ);
    const putting = store.put(READ, { etag: '"e1"', body: 'racing' });
    const wiping = store.wipe();
    await Promise.all([putting, wiping]);
    expect(backing.size()).toBe(0);
  });

  test('a read that begins after the wipe saves normally, under a new key', async () => {
    const { store, backing } = world();
    await saved(store, READ, '"e1"', 'before');
    const oldKey = await backing.key(DAEMON);
    await store.wipe();
    await saved(store, READ, '"e2"', 'after');
    expect((await store.get(READ))?.body).toBe('after');
    expect(await backing.key(DAEMON)).not.toBe(oldKey);
  });

  test("wiping one daemon leaves another daemon's rows and key alone", async () => {
    const { backing, clock } = world();
    const stores = new HeldStores(backing, () => clock.now);
    await saved(stores.for('daemon-a'), READ, '"e1"', 'A');
    await saved(stores.for('daemon-b'), READ, '"e1"', 'B');
    await stores.forget('daemon-a');
    expect(await stores.for('daemon-a').get(READ)).toBeUndefined();
    expect((await stores.for('daemon-b').get(READ))?.body).toBe('B');
  });
});

describe('DeviceHeldStore: one instance per daemon', () => {
  test('HeldStores hands the same instance for a daemon, a new one after forget, and a different one per daemon', async () => {
    const stores = new HeldStores(new MemoryHeldBacking(), () => 1);
    const a = stores.for('daemon-a');
    expect(stores.for('daemon-a')).toBe(a);
    expect(stores.for('daemon-b')).not.toBe(a);
    await stores.forget('daemon-a');
    expect(stores.for('daemon-a')).not.toBe(a);
  });

  test('a read in flight on the instance a forget replaced cannot write into the new pairing', async () => {
    const backing = new MemoryHeldBacking();
    const stores = new HeldStores(backing, () => 1);
    const old = stores.for(DAEMON);
    await old.get(READ);
    await stores.forget(DAEMON);
    await old.put(READ, { etag: '"e1"', body: 'late' });
    expect(backing.size()).toBe(0);
  });
});

describe('DeviceHeldStore: the cap', () => {
  const cap = (over: Partial<HeldCap>): HeldCap => ({
    maxRows: 256,
    maxBytes: 4 * 1024 * 1024,
    maxEntryBytes: 512 * 1024,
    ...over,
  });

  test('evicts the oldest-saved rows past the row limit, never the one just written', async () => {
    const { store, clock } = world({ cap: cap({ maxRows: 3 }) });
    for (const name of ['a', 'b', 'c', 'd', 'e']) {
      clock.now += 1_000;
      await saved(store, `["${name}"]`, `"${name}"`, name);
    }
    expect(await store.get('["a"]')).toBeUndefined();
    expect(await store.get('["b"]')).toBeUndefined();
    expect((await store.get('["c"]'))?.body).toBe('c');
    expect((await store.get('["d"]'))?.body).toBe('d');
    expect((await store.get('["e"]'))?.body).toBe('e');
  });

  test('evicts past the byte limit, oldest first', async () => {
    const { store, clock } = world({ cap: cap({ maxBytes: 2_600 }) });
    const body = 'x'.repeat(1_000);
    for (const name of ['a', 'b', 'c']) {
      clock.now += 1_000;
      await saved(store, `["${name}"]`, `"${name}"`, body);
    }
    expect(await store.get('["a"]')).toBeUndefined();
    expect((await store.get('["c"]'))?.body).toBe(body);
  });

  test('a body over the entry limit is not held, and the older copy of that read goes', async () => {
    const { store } = world({ cap: cap({ maxEntryBytes: 200 }) });
    await saved(store, READ, '"e1"', 'small');
    await saved(store, READ, '"e2"', 'y'.repeat(500));
    expect(await store.get(READ)).toBeUndefined();
  });

  test('the entry limit counts UTF-8 bytes, not UTF-16 units: 300K CJK characters are not held', async () => {
    const { store } = world();
    const body = '漢'.repeat(300_000); // 300K units, 900K bytes in UTF-8: over the 512 KiB limit
    await saved(store, READ, '"e1"', body);
    expect(await store.get(READ)).toBeUndefined();
  });

  test("a daemon's rows do not count against another daemon's cap", async () => {
    const backing = new MemoryHeldBacking();
    const limited = cap({ maxRows: 1 });
    const a = new DeviceHeldStore('daemon-a', backing, { now: () => 1, cap: limited });
    const b = new DeviceHeldStore('daemon-b', backing, { now: () => 2, cap: limited });
    await saved(a, READ, '"e1"', 'A');
    await saved(b, READ, '"e1"', 'B');
    expect((await a.get(READ))?.body).toBe('A');
  });

  test('evictions: oldest first, ties by id, the kept id spared, until it fits', () => {
    const meta = (id: string, savedAt: number, bytes: number): HeldMeta => ({ id, daemonId: DAEMON, savedAt, bytes });
    const metas = [meta('d', 4, 10), meta('a', 1, 10), meta('b', 1, 10), meta('c', 3, 10)];
    expect(evictions(metas, cap({ maxRows: 2 }), 'a')).toEqual(['b', 'c']);
    expect(evictions(metas, cap({ maxBytes: 25 }), 'zz')).toEqual(['a', 'b']);
    expect(evictions(metas, cap({}), 'a')).toEqual([]);
  });
});

describe('DeviceHeldStore: a 304 only moves the clock', () => {
  test('the same etag and body again keeps the sealed bytes and moves savedAt', async () => {
    const { store, backing, clock } = world();
    await saved(store, READ, '"e1"', { n: 1 });
    const id = await rowIdOf(bindingOf(DAEMON, READ));
    const before = backing.peek(id)?.row as { iv: Uint8Array; data: ArrayBuffer };
    clock.now += 60_000;
    const held = await store.get(READ);
    if (held === undefined) throw new Error('nothing held');
    await store.put(READ, { etag: held.etag, body: held.body });
    const after = backing.peek(id)?.row as { iv: Uint8Array; data: ArrayBuffer };
    expect(after).toBe(before); // the very same row object: not sealed again
    expect((await store.get(READ))?.savedAt).toBe(clock.now);
  });

  test('a new etag is sealed afresh', async () => {
    const { store, backing } = world();
    await saved(store, READ, '"e1"', { n: 1 });
    const id = await rowIdOf(bindingOf(DAEMON, READ));
    const before = backing.peek(id)?.row;
    await saved(store, READ, '"e2"', { n: 2 });
    expect(backing.peek(id)?.row).not.toBe(before);
    expect((await store.get(READ))?.body).toEqual({ n: 2 });
  });
});

describe('through heldRead and peekHeld', () => {
  const KEPT = 'GET /v1/ferrets/:ferretId/sends';
  const fakeClient = (
    store: DeviceHeldStore,
    answers: Array<{ status: 200 | 304; etag?: string; body?: unknown }>,
  ) => ({
    call: async () => undefined,
    heldStore: store,
    keeps: (route: string) => route === KEPT,
    conditional: async () => {
      const next = answers.shift();
      if (next === undefined) throw new Error('no answer');
      return next.status === 304
        ? { status: 304 as const, etag: next.etag }
        : { status: 200 as const, etag: next.etag, body: next.body };
    },
  });

  test('a page that reloads over the same backing paints from the held body, then a 304 keeps it', async () => {
    const backing = new MemoryHeldBacking();
    const first = new DeviceHeldStore(DAEMON, backing, { now: () => 100 });
    await heldRead(fakeClient(first, [{ status: 200, etag: '"e1"', body: { rows: [1] } }]) as never, KEPT, {
      params: { ferretId: 'f1' },
    });
    // the page reloads: a new store instance over the same device database
    const second = new DeviceHeldStore(DAEMON, backing, { now: () => 200 });
    const client = fakeClient(second, [{ status: 304, etag: '"e1"' }]);
    expect(await peekHeld(client as never, KEPT, { params: { ferretId: 'f1' } })).toEqual({
      body: { rows: [1] },
      savedAt: 100,
    });
    const read = await heldRead(client as never, KEPT, { params: { ferretId: 'f1' } });
    expect(read).toEqual({ body: { rows: [1] }, unchanged: true });
    expect((await peekHeld(client as never, KEPT, { params: { ferretId: 'f1' } }))?.savedAt).toBe(200);
  });
});

describe('DeviceHeldStore as the vault of another store (the sync cache)', () => {
  test('it seals and opens a row bound to the daemon and the name, and says which daemon it is', async () => {
    const { store } = world();
    expect(store.daemonId).toBe(DAEMON);
    const row = await store.seal('name-1', 'the words');
    expect(row).toBeDefined();
    expect(await store.open('name-1', row)).toBe('the words');
    expect(await store.open('name-2', row)).toBeUndefined();
    expect(await store.open('name-1', { ...row, daemonId: 'other' })).toBeUndefined();
  });

  test('a wipe that wins while the key is being made leaves nothing sealed', async () => {
    const { store, backing } = world();
    const sealing = store.seal('name-1', 'the words');
    await store.wipe();
    expect(await sealing).toBeUndefined();
    expect(backing.size()).toBe(0);
  });

  test('a key a page replaced seals nothing and wipes the daemon, and opens nothing', async () => {
    const { store, backing } = world();
    const own = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    backing.forgeKey(DAEMON, own);
    expect(await store.seal('name-1', 'the words')).toBeUndefined();
    expect(store.generation).toBeGreaterThan(0);
    const fresh = world();
    const row = await fresh.store.seal('name-1', 'the words');
    fresh.backing.forgeKey(DAEMON, own);
    expect(await fresh.store.open('name-1', row)).toBeUndefined();
    expect(fresh.store.generation).toBeGreaterThan(0);
  });

  test('a failure of the crypto itself is thrown to the caller, not mistaken for a wipe', async () => {
    const backing = new MemoryHeldBacking();
    const broken = {
      subtle: {
        generateKey: async () => {
          throw new Error('crypto unavailable');
        },
      },
    } as unknown as Crypto;
    const store = new DeviceHeldStore(DAEMON, backing, { now: () => 1, crypto: broken });
    await expect(store.seal('name-1', 'the words')).rejects.toThrow('crypto unavailable');
  });

  test('a daemon with no key opens nothing', async () => {
    const { store } = world();
    expect(await store.open('name-1', { format: 1 })).toBeUndefined();
  });

  test('a wipe tells every listener at once and waits for them; a listener that fails costs nobody else', async () => {
    const { store } = world();
    const told: string[] = [];
    store.onWipe(() => void told.push('sync'));
    store.onWipe(async () => {
      told.push('async');
      throw new Error('boom');
    });
    const cancel = store.onWipe(() => void told.push('cancelled'));
    cancel();
    const wiping = store.wipe();
    expect(told).toEqual(['sync', 'async']);
    await wiping;
  });
});
