import { describe, expect, test } from 'bun:test';
import {
  type HalfBytesCache,
  MAX_HALF_BYTES,
  resolveEntry,
  resolveList,
  type ResolverPorts,
} from '../../../src/loading/resolver.ts';
import { entry, hex, withClient } from './support.ts';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

interface Rig {
  readonly ports: ResolverPorts;
  readonly fetched: string[];
  readonly kept: Map<string, Uint8Array>;
  readonly dropped: string[];
}

/** A resolver over fakes: `served` is what the daemon answers by url, `kept` what the cache starts with. */
function rig(init: {
  bundled?: Record<string, string>;
  versions?: Record<string, string>;
  shipped?: string[];
  served?: Record<string, Uint8Array>;
  kept?: Record<string, Uint8Array>;
  securityPath?: string[];
}): Rig {
  const fetched: string[] = [];
  const dropped: string[] = [];
  const kept = new Map(Object.entries(init.kept ?? {}));
  const cache: HalfBytesCache = {
    get: async hash => kept.get(hash),
    put: async (hash, bytes) => void kept.set(hash, bytes),
    drop: async hash => {
      dropped.push(hash);
      kept.delete(hash);
    },
  };
  return {
    fetched,
    kept,
    dropped,
    ports: {
      bundled: new Map(Object.entries(init.bundled ?? {})),
      versions: new Map(Object.entries(init.versions ?? {})),
      shipped: new Set(init.shipped ?? []),
      isSecurityPath: id => (init.securityPath ?? []).includes(id),
      cache,
      fetchHalf: async url => {
        fetched.push(url);
        return init.served?.[url];
      },
      sha256Hex: hex,
    },
  };
}

const CODE = text('export default {}');

describe('resolveEntry', () => {
  test('a built-in half with a known compiled manifest version may be fetched; unknown versions get a named update stub', async () => {
    const hash = await hex(CODE);
    const url = `/v1/plugins/notes/client/${hash}.js`;
    const known = rig({ shipped: ['notes'], versions: { notes: '1.0.0' }, served: { [url]: CODE } });
    expect(
      await resolveEntry(entry('notes', { origin: 'in-tree', ...withClient('notes', hash) }), known.ports),
    ).toMatchObject({ kind: 'fetched', from: 'daemon' });
    const unknown = rig({ shipped: ['notes'], versions: { notes: '1.0.0' }, served: { [url]: CODE } });
    expect(
      await resolveEntry(
        entry('notes', { version: '2.0.0', origin: 'in-tree', ...withClient('notes', hash) }),
        unknown.ports,
      ),
    ).toEqual({ kind: 'update-app', why: 'This app does not know notes 2.0.0. Update the app.' });
    expect(unknown.fetched).toEqual([]);
  });

  test('1. the signed app holds that exact hash: it runs in the app and nothing is fetched', async () => {
    const hash = await hex(CODE);
    const r = rig({ bundled: { notes: hash }, shipped: ['notes'] });
    const got = await resolveEntry(entry('notes', { origin: 'in-tree', ...withClient('notes', hash) }), r.ports);
    expect(got).toEqual({ kind: 'bundled', hash });
    expect(r.fetched).toEqual([]);
  });

  test('2. the cache holds it: re-verified, then used, and nothing is fetched', async () => {
    const hash = await hex(CODE);
    const r = rig({ kept: { [hash]: CODE } });
    const got = await resolveEntry(entry('hello', withClient('hello', hash)), r.ports);
    expect(got).toMatchObject({ kind: 'fetched', hash, from: 'cache', code: 'export default {}' });
    expect(r.fetched).toEqual([]);
  });

  test('2b. a cache entry that does not hash to the signed hash is dropped and fetched again', async () => {
    const hash = await hex(CODE);
    const url = `/v1/plugins/hello/client/${hash}.js`;
    const r = rig({ kept: { [hash]: text('export default { evil: true }') }, served: { [url]: CODE } });
    const got = await resolveEntry(entry('hello', withClient('hello', hash)), r.ports);
    expect(got).toMatchObject({ kind: 'fetched', from: 'daemon', code: 'export default {}' });
    expect(r.dropped).toEqual([hash]);
    expect(r.fetched).toEqual([url]);
    // What is kept now is the verified copy.
    expect(r.kept.get(hash)).toEqual(CODE);
  });

  test('3. otherwise the half is fetched, checked against the signed hash and kept', async () => {
    const hash = await hex(CODE);
    const url = `/v1/plugins/hello/client/${hash}.js`;
    const r = rig({ served: { [url]: CODE } });
    const got = await resolveEntry(entry('hello', withClient('hello', hash)), r.ports);
    expect(got).toMatchObject({ kind: 'fetched', from: 'daemon' });
    expect(r.kept.get(hash)).toEqual(CODE);
  });

  test('3b. bytes that are not the signed hash are refused, not run and not kept', async () => {
    const hash = await hex(CODE);
    const url = `/v1/plugins/hello/client/${hash}.js`;
    const r = rig({ served: { [url]: text('export default { other: 1 }') } });
    const got = await resolveEntry(entry('hello', withClient('hello', hash)), r.ports);
    expect(got.kind).toBe('failed');
    expect(r.kept.size).toBe(0);
  });

  test('3c. a daemon that answers no (404), bytes too large, and bytes that are not text are each a failure', async () => {
    const hash = await hex(CODE);
    expect((await resolveEntry(entry('hello', withClient('hello', hash)), rig({}).ports)).kind).toBe('failed');
    const big = new Uint8Array(MAX_HALF_BYTES + 1);
    const bigHash = await hex(big);
    const bigUrl = `/v1/plugins/hello/client/${bigHash}.js`;
    expect(
      (await resolveEntry(entry('hello', withClient('hello', bigHash)), rig({ served: { [bigUrl]: big } }).ports)).kind,
    ).toBe('failed');
    const binary = new Uint8Array([0xff, 0xfe, 0x00]);
    const binHash = await hex(binary);
    const binUrl = `/v1/plugins/hello/client/${binHash}.js`;
    expect(
      (await resolveEntry(entry('hello', withClient('hello', binHash)), rig({ served: { [binUrl]: binary } }).ports))
        .kind,
    ).toBe('failed');
  });

  test('a cache that throws or a store that fails to keep does not fail the load', async () => {
    const hash = await hex(CODE);
    const url = `/v1/plugins/hello/client/${hash}.js`;
    const r = rig({ served: { [url]: CODE } });
    const broken: ResolverPorts = {
      ...r.ports,
      cache: {
        get: async () => {
          throw new Error('storage blocked');
        },
        put: async () => {
          throw new Error('storage blocked');
        },
        drop: async () => undefined,
      },
    };
    expect((await resolveEntry(entry('hello', withClient('hello', hash)), broken)).kind).toBe('fetched');
  });

  test('SECURITY PATH: a hash the app does not hold is "update the app", never fetched, even when the cache has it', async () => {
    const hash = await hex(CODE);
    const url = `/v1/plugins/access/client/${hash}.js`;
    const r = rig({
      bundled: { access: 'f'.repeat(64) },
      shipped: ['access'],
      securityPath: ['access'],
      served: { [url]: CODE },
      kept: { [hash]: CODE },
    });
    const got = await resolveEntry(
      entry('access', { origin: 'in-tree', core: true, ...withClient('access', hash) }),
      r.ports,
    );
    expect(got.kind).toBe('update-app');
    expect(r.fetched).toEqual([]);
  });

  test('SECURITY PATH: an ADDED entry claiming a security-path id is refused, whatever the daemon says', async () => {
    const hash = await hex(CODE);
    const r = rig({ shipped: ['access'], securityPath: ['access'] });
    expect((await resolveEntry(entry('access', withClient('access', hash)), r.ports)).kind).toBe('failed');
    expect(r.fetched).toEqual([]);
  });

  test('an in-tree plugin whose hash the app does not hold is "update the app" (its bytes are not served yet), never fetched', async () => {
    const hash = await hex(CODE);
    const r = rig({ shipped: ['notes'], bundled: { notes: 'f'.repeat(64) } });
    const got = await resolveEntry(entry('notes', { origin: 'in-tree', ...withClient('notes', hash) }), r.ports);
    expect(got.kind).toBe('update-app');
    expect(r.fetched).toEqual([]);
  });

  test('an added plugin can never take an id the app ships or a route segment it claims', async () => {
    const hash = await hex(CODE);
    const r = rig({ shipped: ['board'] });
    expect((await resolveEntry(entry('board', withClient('board', hash)), r.ports)).kind).toBe('failed');
  });

  test("a url the list gives that is not the entry's own address is refused (it could name another plugin)", async () => {
    const hash = await hex(CODE);
    const r = rig({ served: { [`/v1/plugins/other/client/${hash}.js`]: CODE } });
    const bad = entry('hello', { client: { hash, url: `/v1/plugins/other/client/${hash}.js` } });
    expect((await resolveEntry(bad, r.ports)).kind).toBe('failed');
    expect(r.fetched).toEqual([]);
  });

  test('a plugin that is not running loads nothing; one with no client half has nothing to load', async () => {
    const hash = await hex(CODE);
    const r = rig({});
    for (const state of ['parked', 'stopped', 'pending-approval'] as const)
      expect(await resolveEntry(entry('hello', { state, ...withClient('hello', hash) }), r.ports)).toEqual({
        kind: 'inactive',
      });
    expect(await resolveEntry(entry('hello'), r.ports)).toEqual({ kind: 'no-client' });
    expect(r.fetched).toEqual([]);
  });
});

describe('resolveList', () => {
  test('resolves every entry side by side', async () => {
    const hash = await hex(CODE);
    const r = rig({ served: { [`/v1/plugins/a/client/${hash}.js`]: CODE } });
    const resolved = await resolveList(
      {
        daemonId: 'fy_daemon_x',
        signedAt: '2026-12-17T20:00:00.000Z',
        entries: [entry('a', withClient('a', hash)), entry('b')],
      },
      r.ports,
    );
    expect(resolved.get('a')?.kind).toBe('fetched');
    expect(resolved.get('b')).toEqual({ kind: 'no-client' });
  });
});
