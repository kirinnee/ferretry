import { describe, expect, test } from 'bun:test';
import {
  bundledHashes,
  isSecurityPath,
  SECURITY_PATH_IDS,
  slotOpenToFetched,
  takenNames,
} from '../../../src/loading/claims.ts';
import { inListOrder } from '../../../src/loading/panels.tsx';
import { DaemonLoader, type DaemonLoaderPorts } from '../../../src/loading/daemon-loader.ts';
import { LoadingHub } from '../../../src/loading/hub.ts';
import type { ListVerdict, VerifiedPluginList } from '../../../src/loading/plugin-list.ts';
import type { Resolution } from '../../../src/loading/resolver.ts';
import type { FetchedPluginPort } from '../../../src/loading/wall.ts';
import { entry, HASH_A, HASH_B, withClient } from './support.ts';

const list = (...ids: string[]): VerifiedPluginList => ({
  daemonId: 'd',
  signedAt: '2026-12-17T20:00:00.000Z',
  entries: ids.map(id => entry(id, withClient(id, HASH_A))),
});

function rig(overrides: Partial<DaemonLoaderPorts> = {}) {
  const running: (readonly string[])[] = [];
  let body: unknown = 'body';
  let verdict: ListVerdict = { ok: true, list: list('hello') };
  let resolution: Resolution = { kind: 'fetched', hash: HASH_A, code: 'x', from: 'daemon' };
  let reads = 0;
  const ports: DaemonLoaderPorts = {
    mayRead: () => true,
    read: async () => {
      reads += 1;
      return body;
    },
    verify: async () => verdict,
    resolve: async l => new Map(l.entries.map(e => [e.id, resolution] as const)),
    running: ids => running.push(ids),
    ...overrides,
  };
  return {
    loader: new DaemonLoader(ports),
    running,
    reads: () => reads,
    set: (next: { verdict?: ListVerdict; resolution?: Resolution; body?: unknown }) => {
      verdict = next.verdict ?? verdict;
      resolution = next.resolution ?? resolution;
      body = next.body ?? body;
    },
  };
}

describe('DaemonLoader', () => {
  test('a verified list is resolved, listed, and the added plugins that run here are told to the client', async () => {
    const r = rig();
    const seen: string[] = [];
    r.loader.subscribe(() => seen.push(r.loader.snapshot.status));
    await r.loader.refresh();
    expect(r.loader.snapshot.status).toBe('ready');
    expect(r.loader.snapshot.plugins.map(p => p.entry.id)).toEqual(['hello']);
    expect(r.running).toEqual([['hello']]);
    expect(seen).toEqual(['ready']);
  });

  test('an in-tree or bundled plugin is not an added plugin that "runs here"', async () => {
    const r = rig({
      resolve: async l => new Map(l.entries.map(e => [e.id, { kind: 'bundled', hash: HASH_A } as const])),
    });
    await r.loader.refresh();
    expect(r.running).toEqual([[]]);
  });

  test('a REFUSED list is a verdict: everything fetched stops running and the sentence says why', async () => {
    const r = rig();
    await r.loader.refresh();
    r.set({ verdict: { ok: false, why: 'the plugin list signature does not verify' } });
    await r.loader.refresh();
    expect(r.loader.snapshot).toEqual({
      status: 'refused',
      why: 'the plugin list signature does not verify',
      plugins: [],
    });
    expect(r.running.at(-1)).toEqual([]);
  });

  test('a list that could not be READ is no verdict: what was loaded stays loaded', async () => {
    let fail = false;
    const r = rig({
      read: async () => {
        if (fail) throw new Error('the relay did not answer');
        return 'body';
      },
    });
    await r.loader.refresh();
    fail = true;
    await r.loader.refresh();
    expect(r.loader.snapshot.status).toBe('ready');
    expect(r.loader.snapshot.plugins).toHaveLength(1);
    expect(r.loader.snapshot.why).toBe('the relay did not answer');
    // A throw with no sentence still says something.
    const bare = rig({ read: async () => Promise.reject('x') });
    await bare.loader.refresh();
    expect(bare.loader.snapshot.why).toBe('the plugin list could not be read');
  });

  test('refreshes asked while one runs coalesce into ONE more run', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    let calls = 0;
    const r = rig({
      read: async () => {
        calls += 1;
        if (calls === 1) await gate;
        return 'body';
      },
    });
    const first = r.loader.refresh();
    void r.loader.refresh();
    void r.loader.refresh();
    release();
    await first;
    expect(calls).toBe(2);
  });

  test('a run queued while a read is in flight asks again only if the daemon may still be asked (blocked whole meanwhile)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    let calls = 0;
    let askable = true;
    const r = rig({
      mayRead: () => askable,
      read: async () => {
        calls += 1;
        if (calls === 1) await gate;
        return 'body';
      },
    });
    const first = r.loader.refresh();
    void r.loader.refresh();
    // A reconnect learns the daemon is blocked whole while the first read is still in flight.
    askable = false;
    release();
    await first;
    expect(calls).toBe(1);
    // The run in flight stops too, and neither it nor the skipped one changes what is held; a later refresh asks nothing.
    expect(r.loader.snapshot.status).toBe('unread');
    expect(r.running).toEqual([]);
    await r.loader.refresh();
    expect(calls).toBe(1);
  });

  test('a daemon blocked whole while its list was being verified is asked for no half and runs nothing', async () => {
    let askable = true;
    let halves = 0;
    const r = rig({
      mayRead: () => askable,
      // The block is learned while the list is verified: the run had already passed the read boundary.
      verify: async () => {
        askable = false;
        return { ok: true, list: list('hello') };
      },
      resolve: async () => {
        halves += 1;
        return new Map();
      },
    });
    await r.loader.refresh();
    expect(halves).toBe(0);
    expect(r.running).toEqual([]);
    expect(r.loader.snapshot.status).toBe('unread');
  });

  test('a daemon blocked whole while its halves were being fetched runs none of them and changes nothing held', async () => {
    let askable = true;
    const r = rig({
      mayRead: () => askable,
      resolve: async l => {
        askable = false;
        return new Map(
          l.entries.map(e => [e.id, { kind: 'fetched', hash: HASH_A, code: 'x', from: 'daemon' } as const]),
        );
      },
    });
    await r.loader.refresh();
    expect(r.running).toEqual([]);
    expect(r.loader.snapshot.status).toBe('unread');
  });

  test('a half described once keeps its description across refreshes of the same hash and loses it for a new one', async () => {
    const r = rig();
    await r.loader.refresh();
    r.loader.noteDescribed('hello', HASH_A, { title: 'Hello', panels: [] });
    expect(r.loader.snapshot.plugins[0]?.described).toEqual({ title: 'Hello', panels: [] });
    await r.loader.refresh();
    expect(r.loader.snapshot.plugins[0]?.described).toEqual({ title: 'Hello', panels: [] });
    r.set({ resolution: { kind: 'fetched', hash: HASH_B, code: 'y', from: 'daemon' } });
    await r.loader.refresh();
    expect(r.loader.snapshot.plugins[0]?.described).toBeUndefined();
    // A description for another hash than the one on the row is not attached.
    r.loader.noteDescribed('hello', HASH_A, { failed: 'stale' });
    expect(r.loader.snapshot.plugins[0]?.described).toBeUndefined();
  });

  test('an entry the resolver says nothing of is a failure on its row, not a crash', async () => {
    const r = rig({ resolve: async () => new Map() });
    await r.loader.refresh();
    expect(r.loader.snapshot.plugins[0]?.resolution.kind).toBe('failed');
  });

  test('a disposed loader changes nothing more and stops everything it ran', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    const r = rig({
      read: async () => {
        await gate;
        return 'body';
      },
    });
    const reading = r.loader.refresh();
    r.loader.dispose();
    release();
    await reading;
    expect(r.loader.snapshot.status).toBe('unread');
    expect(r.running.at(-1)).toEqual([]);
    // A failed read after dispose says nothing either.
    const late = rig({ read: async () => Promise.reject(new Error('x')) });
    const pending = late.loader.refresh();
    late.loader.dispose();
    await pending;
    expect(late.loader.snapshot.status).toBe('unread');
  });
});

describe('LoadingHub', () => {
  const port: FetchedPluginPort = { request: async () => ({ status: 200, body: null }), listen: () => () => undefined };
  const hub = () =>
    new LoadingHub({
      resolver: {
        bundled: new Map(),
        shipped: new Set(),
        isSecurityPath: () => false,
        cache: { get: async () => undefined, put: async () => undefined, drop: async () => undefined },
        sha256Hex: async () => HASH_A,
      },
      verify: async () => ({ ok: true, list: list('hello') }),
    });

  test('each daemon has its own wall made from its own port; a list change event refreshes only that daemon', async () => {
    const h = hub();
    const stops: string[] = [];
    const fire: Record<string, () => void> = {};
    const reads: string[] = [];
    for (const daemon of ['a', 'b'])
      h.attach(daemon, {
        mayReadList: () => true,
        readList: async () => {
          reads.push(daemon);
          return 'body';
        },
        readHalf: async () => new TextEncoder().encode('x'),
        running: () => undefined,
        port,
        onListChanged: l => {
          fire[daemon] = l;
          return () => stops.push(daemon);
        },
      });
    expect(h.wallOf('a')?.daemon).toBe('a');
    expect(h.wallOf('b')?.daemon).toBe('b');
    expect(h.wallOf('a')).not.toBe(h.wallOf('b'));
    fire.a?.();
    await Promise.resolve();
    await h.loaderOf('a')?.refresh();
    expect(reads.every(r => r === 'a')).toBe(true);
    expect(h.wallOf('c')).toBeUndefined();
    expect(h.plugins('c')).toEqual([]);
    expect(h.entry('a', 'hello')?.id).toBe('hello');
    expect(h.entry('a', 'nothing')).toBeUndefined();
    const versions: number[] = [];
    h.subscribe(() => versions.push(h.version()));
    h.detach('a');
    h.detach('a');
    expect(stops).toEqual(['a']);
    expect(h.loaderOf('a')).toBeUndefined();
    expect(versions).toHaveLength(1);
    // A second attach replaces the first.
    const second = h.attach('b', {
      mayReadList: () => true,
      readList: async () => 'x',
      readHalf: async () => undefined,
      running: () => undefined,
      port,
      onListChanged: () => () => stops.push('b2'),
    });
    expect(h.loaderOf('b')).toBe(second);
    expect(stops).toContain('b');
  });
});

describe('LoadingHub compiled access', () => {
  test('a fetched built-in gets compiled access; an app that must be updated gets its sentence and none', async () => {
    const h = new LoadingHub({
      resolver: {
        bundled: new Map(),
        shipped: new Set(),
        isSecurityPath: () => false,
        cache: { get: async () => undefined, put: async () => undefined, drop: async () => undefined },
        sha256Hex: async () => HASH_A,
      },
      verify: async () => ({
        ok: true,
        list: {
          daemonId: 'd',
          signedAt: '2026-12-17T20:00:00.000Z',
          entries: [
            entry('hello', withClient('hello', HASH_A)),
            entry('board', { ...withClient('board', HASH_B), origin: 'in-tree', version: '9.0.0' }),
          ],
        },
      }),
    });
    const loader = h.attach('d', {
      mayReadList: () => true,
      readList: async () => 'body',
      readHalf: async () => new TextEncoder().encode('x'),
      running: () => undefined,
      port: { request: async () => ({ status: 200, body: null }), listen: () => () => undefined },
      compiled: () => ({ client: {} as never, routes: new Set(), sockets: new Set(), events: new Map() }),
      onListChanged: () => () => undefined,
    });
    await loader.refresh();
    const wall = h.wallOf('d');
    expect(wall?.compiled('hello')).toBe(true);
    expect(wall?.compiled('board')).toBe(false);
    const sent: unknown[] = [];
    const gate = wall?.open('board', message => sent.push(message), {
      onDescribed: () => undefined,
      onFailed: () => undefined,
      onRendered: () => undefined,
      onBeat: () => undefined,
      onError: () => undefined,
      onResize: () => undefined,
    });
    gate?.receive({
      kind: 'request',
      id: 1,
      method: 'GET',
      path: '/v1/board/x',
      route: 'GET /v1/board/:id',
      params: {},
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(JSON.stringify(sent)).toContain('Update the app');
    gate?.close();
    // A plugin the list does not name has neither.
    expect(wall?.compiled('unlisted')).toBe(false);
  });
});

describe('what the app knows of itself', () => {
  test("security-path ids are the core ids and the takers of the kernel's security hooks", () => {
    for (const id of ['kernel', 'gate', 'vault', 'ferrets', 'asks', 'mailbox', 'connections', 'access', 'catalogs'])
      expect(isSecurityPath(id)).toBe(true);
    expect(isSecurityPath('board')).toBe(false);
    expect(SECURITY_PATH_IDS.size).toBeGreaterThanOrEqual(9);
  });

  test('names an added plugin cannot take: every shipped id and the first segment of every declared route', () => {
    const surfaces = [
      {
        id: 'board',
        manifest: {
          actions: {
            routes: [{ key: 'GET /v1/board/:id' }, { key: 'GET /v1/cards' }, { key: 'GET /v1/:pluginId/*rest' }],
          },
        },
        clientHash: HASH_A,
      },
      { id: 'quiet', manifest: {} },
    ] as never;
    const taken = takenNames(surfaces);
    for (const name of ['board', 'cards', 'quiet', 'plugins', 'plugin-host']) expect(taken.has(name)).toBe(true);
    expect(taken.has('hello')).toBe(false);
    expect(bundledHashes(surfaces)).toEqual(new Map([['board', HASH_A]]));
  });
});

describe('where a fetched half may draw', () => {
  test("a shell slot is open; a slot a security-path or shipped plugin owns is closed; another plugin's own is open", () => {
    const shipped = new Set(['runtimes', 'board']);
    for (const slot of ['ferret.side', 'settings', 'card.detail']) expect(slotOpenToFetched(slot, shipped)).toBe(true);
    for (const slot of [
      'vault.input-card-codes',
      'access.device-note',
      'gate.unlock',
      'runtimes.sign-in',
      'board.card',
    ])
      expect(slotOpenToFetched(slot, shipped)).toBe(false);
    expect(slotOpenToFetched('hello.extras', shipped)).toBe(true);
    expect(slotOpenToFetched('plainslot', shipped)).toBe(true);
  });

  test("a named slot takes a fetched panel only by its qualified name, in the layout's order", () => {
    const panel = (plugin: string, id: string) => ({
      plugin,
      id,
      slot: 'ferret.side',
      order: 1,
      walled: true as const,
    });
    const walled = [panel('hello', 'a'), panel('hello', 'b'), panel('other', 'c'), panel('hello', 'queue')];
    const name = (p: { plugin: string; id: string }) => `${p.plugin}.${p.id}`;
    const compiled = (plugin: string, id: string) => ({ plugin, id, slot: 'ferret.side', order: 1 });
    // The compiled panels are named by bare id; the fetched ones sit among them where the list puts them, not after them.
    const placed = [compiled('notes', 'note'), compiled('queue', 'queue'), compiled('tail', 'tail')];
    expect(inListOrder(['note', 'hello.b', 'queue', 'x.y', 'hello.a', 'tail'], placed, walled).map(name)).toEqual([
      'notes.note',
      'hello.b',
      'queue.queue',
      'hello.a',
      'tail.tail',
    ]);
    expect(inListOrder(['queue', 'hello.b'], [], walled).map(name)).toEqual(['hello.b']);
    expect(inListOrder([], [], walled)).toEqual([]);
  });
});
