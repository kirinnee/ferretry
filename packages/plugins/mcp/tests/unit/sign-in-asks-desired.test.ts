import { describe, expect, test } from 'bun:test';
import { LaunchPartsRefusal } from '@ferretry/core-ferrets/contract';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { EMPTY_MCP_SIGN_IN_ASKS, type McpSignInAsksFile } from '../../contract/index.ts';
import { signInAskNeeds } from '../../daemon/features/sign-in-asks/desired.ts';
import { signInAsksFeature } from '../../daemon/features/sign-in-asks/index.ts';
import { McpCatalog } from '../../daemon/lib/catalog/service.ts';
import { KnownAndFerretFolders } from '../../daemon/lib/inventory/folders.ts';
import type { SignInNeed } from '../../daemon/lib/sign-in-asks/service.ts';

interface Server {
  readonly component: string;
  readonly generation: string;
  readonly reason: 'refused' | 'no-token';
  signed: boolean;
}
type Ferret = { id: string; harness: string; folder: string; state: string; runtime?: string };

/** A machine with one profile binding `m`, plus ferrets whose repository servers the catalog reads (or refuses to). */
function world() {
  const warned: string[] = [];
  const servers: Server[] = [];
  const ferrets: Ferret[] = [];
  const unreadable = new Map<string, Error>();
  const subjects = new Map<string, string[]>();
  const read: string[] = [];
  const seen: { unproven: ((component: string) => boolean) | undefined }[] = [];
  let bindings: object | undefined = { list: async () => [{ id: 'work' }], layers: async () => ({ mcp: ['m'] }) };
  let listFails = false;
  const needs = () =>
    signInAskNeeds({
      items: () => new Map([['m', { auth: 'oauth', url: 'https://m.test/mcp', everywhere: true }]]) as never,
      runtimes: () => bindings as never,
      ferrets: {
        list: async () => {
          if (listFails) throw new Error('ferrets unavailable');
          return ferrets;
        },
      } as never,
      catalog: () =>
        ({
          live: async (subject: { id: string }) => {
            read.push(subject.id);
            const failure = unreadable.get(subject.id);
            if (failure !== undefined) throw failure;
            return {
              items: new Map(),
              blocked: [],
              repo: (subjects.get(subject.id) ?? []).map(subject => ({ subject })),
            };
          },
        }) as never,
      oauth: () => ({
        signInNeeds: async (bound: ReadonlySet<string>, unproven?: (component: string) => boolean) => {
          seen.push({ unproven });
          return servers
            .filter(server => !server.signed && (bound.has(server.component) || unproven?.(server.component) === true))
            .map(server => ({
              server: server.component,
              generation: server.generation,
              reason: server.reason,
              ...(bound.has(server.component) ? {} : { unproven: true as const }),
            }));
        },
      }),
      log: { warn: (line: string) => warned.push(line) },
    });
  return {
    needs,
    warned,
    servers,
    ferrets,
    unreadable,
    subjects,
    read,
    seen,
    unbindProfiles: () => {
      bindings = undefined;
    },
    failList: () => {
      listFails = true;
    },
  };
}

const ferret = (id: string, extra: Partial<Ferret> = {}): Ferret => ({
  id,
  harness: 'codex',
  folder: `/w/${id}`,
  state: 'idle',
  runtime: 'work',
  ...extra,
});
const refusal = () => new LaunchPartsRefusal('/w/secret-path/.codex/config.toml has another key: token=abc');

describe('what the sign-in requests are derived from', () => {
  test('one unreadable ferret never stops the pass: the readable ones still bind, and the log names no content', async () => {
    const w = world();
    w.servers.push({ component: 'proj:a', generation: 'g', reason: 'no-token', signed: false });
    w.ferrets.push(ferret('bad'), ferret('good'));
    w.unreadable.set('bad', refusal());
    w.subjects.set('good', ['proj:a']);
    const needs = w.needs();
    expect(await needs()).toEqual([{ server: 'proj:a', generation: 'g', reason: 'no-token' }]);
    await needs();
    await needs();
    expect(w.warned).toHaveLength(1);
    expect(w.warned[0]).toContain('bad');
    expect(w.warned[0]).not.toContain('secret-path');
    expect(w.warned[0]).not.toContain('token=abc');
    w.unreadable.set('bad', new Error('EACCES'));
    await needs();
    expect(w.warned).toHaveLength(2); // another reason is another line
  });

  test('stopped ferrets and ferrets without a local folder are never read', async () => {
    const w = world();
    w.ferrets.push(ferret('gone', { state: 'stopped' }), ferret('linked', { folder: undefined as never }));
    await w.needs()();
    expect(w.read).toEqual([]);
  });

  test('a full pass asks for nothing unproven; a partial pass treats only non-machine servers as unproven', async () => {
    const w = world();
    w.ferrets.push(ferret('good'));
    await w.needs()();
    expect(w.seen.at(-1)?.unproven).toBeUndefined();
    w.ferrets.push(ferret('bad'));
    w.unreadable.set('bad', refusal());
    await w.needs()();
    const unproven = w.seen.at(-1)?.unproven;
    expect([unproven?.('m'), unproven?.('proj:a')]).toEqual([false, true]);
  });

  test('a failure of the whole read still ends the pass: unreadable bindings or an unreadable ferret list', async () => {
    const w = world();
    w.unbindProfiles();
    await expect(w.needs()()).rejects.toThrow('profile bindings');
    const list = world();
    list.failList();
    await expect(list.needs()()).rejects.toThrow('ferrets unavailable');
  });
});

describe('requests while one ferret cannot be read', () => {
  function machine() {
    const w = world();
    const store = new StubAsksV2Store();
    let file: McpSignInAsksFile = EMPTY_MCP_SIGN_IN_ASKS;
    const boot = () =>
      signInAsksFeature({
        kernel: {
          log: { warn: () => undefined },
          state: {
            read: async () => ({ ok: true, value: file }),
            write: async (_: unknown, value: McpSignInAsksFile) => {
              file = structuredClone(value);
            },
          },
        } as never,
        asks: () => store.view('mcp'),
        desired: w.needs() as () => Promise<readonly SignInNeed[]>,
        nameOf: server => server,
      });
    const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open').length;
    return { w, store, file: () => file, boot, open };
  }

  test('a finished sign-in closes, an unbound project ask stays, a new refusal raises, a restart changes nothing, a full pass converges', async () => {
    const m = machine();
    const { w } = m;
    w.servers.push(
      { component: 'proj:a', generation: 'g', reason: 'no-token', signed: false }, // P: only the ferret that will break binds it
      { component: 'proj:b', generation: 'g', reason: 'no-token', signed: false }, // Q: bound by a readable ferret
    );
    w.ferrets.push(ferret('x'), ferret('ok'));
    w.subjects.set('x', ['proj:a']);
    w.subjects.set('ok', ['proj:b']);
    let feature = m.boot();
    await feature.retry();
    expect(m.open()).toBe(2);
    const sequences = { ...m.file().sequences };

    w.unreadable.set('x', refusal()); // now a partial pass
    w.servers[1]!.signed = true; // Q finished: positive evidence, its ask closes
    w.servers.push({ component: 'm', generation: 'g', reason: 'refused', signed: false }); // a new refusal on a machine server
    await feature.retry();
    expect(m.open()).toBe(2); // P kept, m raised, Q closed
    feature = m.boot(); // a restart in the middle of the partial pass
    await feature.retry();
    await feature.retry();
    expect(m.open()).toBe(2);
    expect(m.file().sequences?.[Object.keys(sequences)[0] ?? '']).toBe(sequences[Object.keys(sequences)[0] ?? '']);
    const before = m.store.asks.size;

    w.servers[0]!.signed = true; // P finished while its ferret is still unreadable: positive evidence
    await feature.retry();
    expect(m.open()).toBe(1);

    w.unreadable.delete('x'); // the first full pass converges
    await feature.retry();
    await feature.retry();
    expect(m.open()).toBe(1);
    expect(m.store.asks.size).toBeLessThanOrEqual(before);
  });

  test('an unbound project ask is withdrawn on a full pass, and kept through a partial one', async () => {
    const m = machine();
    const { w } = m;
    w.servers.push({ component: 'proj:a', generation: 'g', reason: 'no-token', signed: false });
    w.ferrets.push(ferret('x'));
    w.subjects.set('x', ['proj:a']);
    const feature = m.boot();
    await feature.retry();
    expect(m.open()).toBe(1);
    w.subjects.set('x', []); // unbound, but another ferret cannot be read
    w.ferrets.push(ferret('bad'));
    w.unreadable.set('bad', refusal());
    await feature.retry();
    expect(m.open()).toBe(1);
    w.unreadable.delete('bad');
    await feature.retry();
    expect(m.open()).toBe(0);
  });
});

test('R4 with the real catalog: a running Codex ferret whose folder is gone does not freeze every request', async () => {
  const catalog = new McpCatalog({
    folders: new KnownAndFerretFolders(
      async () => [{ root: '/gone', project: '/gone' }],
      async () => [],
    ),
    project: async () => undefined,
    documents: { read: async () => null },
    mcpFormat: (harness: string) => (harness === 'codex' ? 'toml' : 'json'),
    physical: async () => {
      throw new Error('ENOENT');
    },
    store: { read: async () => ({ format: 1, grants: [], ferrets: {}, projects: {} }), write: async () => undefined },
    items: () => new Map(),
    layered: async () => new Set(),
    ferrets: { get: async () => undefined },
    facts: async (root: string) => ({ common: root }),
    orgs: { effective: () => [] },
    now: () => 0,
  } as never);
  const running: unknown[] = [];
  const warned: string[] = [];
  let signedIn = false;
  const store = new StubAsksV2Store();
  let file: McpSignInAsksFile = EMPTY_MCP_SIGN_IN_ASKS;
  const asks = signInAsksFeature({
    kernel: {
      log: { warn: () => undefined },
      state: {
        read: async () => ({ ok: true, value: file }),
        write: async (_: unknown, value: McpSignInAsksFile) => {
          file = value;
        },
      },
    } as never,
    asks: () => store.view('mcp'),
    desired: signInAskNeeds({
      items: () => new Map([['linear', { auth: 'oauth', url: 'https://l.test/mcp', everywhere: true }]]) as never,
      runtimes: () => ({ list: async () => [{ id: 'work' }], layers: async () => ({ mcp: ['linear'] }) }) as never,
      ferrets: { list: async () => running } as never,
      catalog: () => catalog,
      oauth: () => ({
        signInNeeds: async (bound: ReadonlySet<string>) =>
          bound.has('linear') && !signedIn ? [{ server: 'linear', generation: 'g', reason: 'refused' }] : [],
      }),
      log: { warn: (line: string) => warned.push(line) },
    }) as never,
    nameOf: server => server,
  });
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open').length;
  await asks.retry();
  expect(open()).toBe(1);
  running.push({ id: 'c1', harness: 'codex', folder: '/gone', state: 'idle', runtime: 'work' });
  signedIn = true;
  await asks.retry();
  expect(open()).toBe(0);
  expect(warned).toHaveLength(1);
});
