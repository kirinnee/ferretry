import { describe, expect, test } from 'bun:test';
import {
  EMPTY_MCP_WRAPPER_GRANTS,
  MCP_WRAPPER_GRANT_END_BOUND_MS,
  MCP_WRAPPER_SWEEP_MS,
  type McpWrapperGrantsFile,
} from '../../contract/index.ts';
import { StateGrantStore } from '../../daemon/adapters/wrapper-grants-store.ts';
import { ferretsBehind } from '../../daemon/lib/wrapper/behind.ts';
import { upstreamDigest } from '../../daemon/lib/wrapper/digest.ts';
import { GrantLedger, type GrantStore } from '../../daemon/lib/wrapper/ledger.ts';
import { reconcile } from '../../daemon/lib/wrapper/reconcile.ts';
import { grantsToEnd } from '../../daemon/lib/wrapper/sweep.ts';
import { settle } from '../support/wrapper-fakes.ts';

const URL_A = 'https://a.example.test/mcp';
const hex = (c: string): string => c.repeat(64);

describe('which grants end', () => {
  const old = 1_000_000;
  const now = old + 10 * MCP_WRAPPER_SWEEP_MS;
  const grant = (server: string, ferret: string, grantedAt = old) => ({ server, ferret, grantedAt, version: 1 });

  test('a ferret that is not running loses every grant, however long ago the event that said so was dropped', () => {
    const ended = grantsToEnd({
      grants: [grant('a', 'gone'), grant('b', 'gone'), grant('a', 'up')],
      now,
      running: new Set(['up']),
      bound: new Map([['up', new Set(['a'])]]),
    });
    expect(ended.map(end => `${end.server}:${end.ferret}`)).toEqual(['a:gone', 'b:gone']);
  });

  test('a grant on a server the ferret’s launch no longer holds ends, one it still holds does not', () => {
    const ended = grantsToEnd({
      grants: [grant('a', 'up'), grant('b', 'up')],
      now,
      running: new Set(['up']),
      bound: new Map([['up', new Set(['a'])]]),
    });
    expect(ended).toEqual([grant('b', 'up')]);
  });

  test('a launch that could not be read ends nothing for a running ferret', () => {
    expect(grantsToEnd({ grants: [grant('a', 'up')], now, running: new Set(['up']), bound: new Map() })).toEqual([]);
  });

  test('a missed launch event still ends superseded or unproved grants even when the server and bindings are unchanged', () => {
    const current = { ...grant('a', 'up'), launchId: hex('a'), upstreamDigest: hex('b') };
    const superseded = { ...current, launchId: hex('c') };
    const unproved = { ...grant('a', 'up'), upstreamDigest: hex('b') };
    expect(
      grantsToEnd({
        grants: [superseded, current, unproved],
        now,
        running: new Set(['up']),
        bound: new Map([['up', new Set(['a'])]]),
        upstreams: new Map([['a', hex('b')]]),
        launches: new Map([['up', hex('a')]]),
      }),
    ).toEqual([superseded, unproved]);
  });

  test('a grant younger than one sweep is kept (its launch may not be recorded as running yet)', () => {
    expect(
      grantsToEnd({
        grants: [grant('a', 'new', now - MCP_WRAPPER_SWEEP_MS + 1)],
        now,
        running: new Set(),
        bound: new Map(),
      }),
    ).toEqual([]);
    expect(
      grantsToEnd({
        grants: [grant('a', 'new', now - MCP_WRAPPER_SWEEP_MS)],
        now,
        running: new Set(),
        bound: new Map(),
      }),
    ).toHaveLength(1);
  });

  test('two sweeps are the bound the contract names', () => {
    expect(MCP_WRAPPER_GRANT_END_BOUND_MS).toBe(2 * MCP_WRAPPER_SWEEP_MS);
  });
});

describe('what a restarted daemon starts again', () => {
  const proof = {
    launches: new Map([
      ['f1', hex('a')],
      ['f2', hex('a')],
    ]),
    bound: new Map([
      ['f1', new Set(['a', 'b', 'c', 'gone'])],
      ['f2', new Set(['a'])],
    ]),
  };
  const file: McpWrapperGrantsFile = {
    format: 1,
    ports: { a: 40_001, b: 40_002 },
    grants: [
      { server: 'a', upstreamDigest: upstreamDigest(URL_A), ferret: 'f1', grantDigest: hex('1'), grantedAt: 5 },
      {
        server: 'a',
        upstreamDigest: upstreamDigest(URL_A),
        ferret: 'f2',
        grantDigest: hex('2'),
        grantedAt: 6,
        moved: true,
      },
      { server: 'a', upstreamDigest: upstreamDigest(URL_A), ferret: 'stopped', grantDigest: hex('3'), grantedAt: 7 },
      {
        server: 'b',
        upstreamDigest: upstreamDigest('https://old.example.test'),
        ferret: 'f1',
        grantDigest: hex('4'),
        grantedAt: 8,
      },
      { server: 'gone', upstreamDigest: upstreamDigest(URL_A), ferret: 'f1', grantDigest: hex('5'), grantedAt: 9 },
      { server: 'c', upstreamDigest: upstreamDigest(URL_A), ferret: 'f1', grantDigest: hex('6'), grantedAt: 10 },
    ],
  };
  const resolve = (server: string) =>
    server === 'gone' ? undefined : { url: server === 'b' ? 'https://new.example.test' : URL_A, access: `A_${server}` };

  test('only wrappers with a running ferret behind them, on their port, holding that ferret’s launch', () => {
    const saved = { ...file, grants: file.grants.map(grant => ({ ...grant, launchId: hex('a') })) };
    const restored = reconcile({ ...proof, file: saved, running: new Set(['f1', 'f2']), resolve });
    expect(restored.map(entry => entry.server)).toEqual(['a', 'c']);
    expect(restored[0]).toEqual({
      server: 'a',
      url: URL_A,
      access: 'A_a',
      port: 40_001,
      grants: [
        { ferret: 'f1', digest: hex('1'), grantedAt: 5, launchId: hex('a') },
        { ferret: 'f2', digest: hex('2'), grantedAt: 6, moved: true, launchId: hex('a') },
      ],
    });
    // No remembered port: none is claimed.
    expect(restored[1]).toEqual({
      server: 'c',
      url: URL_A,
      access: 'A_c',
      grants: [{ ferret: 'f1', digest: hex('6'), grantedAt: 10, launchId: hex('a') }],
    });
  });

  test('a grant whose ferret is not running is not given back, and nothing running means nothing started', () => {
    expect(reconcile({ ...proof, file, running: new Set(['nobody']), resolve })).toEqual([]);
    expect(reconcile({ ...proof, file: EMPTY_MCP_WRAPPER_GRANTS, running: new Set(['f1']), resolve })).toEqual([]);
    expect(reconcile({ ...proof, file, running: new Set(['f1']), resolve })).toEqual([]); // old records carry no committed launch proof
  });

  test('two grants of one ferret on a server leave the later one', () => {
    const twice: McpWrapperGrantsFile = {
      format: 1,
      ports: {},
      grants: [
        { server: 'a', upstreamDigest: upstreamDigest(URL_A), ferret: 'f1', grantDigest: hex('1'), grantedAt: 1 },
        { server: 'a', upstreamDigest: upstreamDigest(URL_A), ferret: 'f1', grantDigest: hex('2'), grantedAt: 2 },
      ],
    };
    twice.grants = twice.grants.map(grant => ({ ...grant, launchId: hex('a') }));
    expect(reconcile({ ...proof, file: twice, running: new Set(['f1']), resolve })[0]?.grants).toEqual([
      { ferret: 'f1', digest: hex('2'), grantedAt: 2, launchId: hex('a') },
    ]);
  });
});

describe('the ferrets behind on a server', () => {
  const bound = new Map<string, ReadonlySet<string>>([
    ['no-grant', new Set(['a'])],
    ['has-grant', new Set(['a'])],
    ['moved', new Set(['a'])],
    ['not-bound', new Set(['b'])],
  ]);
  const base = {
    running: ['no-grant', 'has-grant', 'moved', 'not-bound', 'unread'],
    bound,
    server: 'a',
    holders: new Map([
      ['has-grant', { moved: false }],
      ['moved', { moved: true }],
    ]),
    refused: false,
  };

  test('those with no grant and those whose wrapper moved; never one that does not carry it or whose launch is unread', () => {
    expect(ferretsBehind(base)).toEqual(['no-grant', 'moved']);
  });

  test('a refused sign-in puts every ferret that carries the server behind, grant or not', () => {
    expect(ferretsBehind({ ...base, refused: true })).toEqual(['no-grant', 'has-grant', 'moved']);
  });

  test('nobody running, nobody behind', () => {
    expect(ferretsBehind({ ...base, running: [] })).toEqual([]);
  });
});

describe('the grant ledger', () => {
  const some: McpWrapperGrantsFile = { format: 1, ports: { a: 40_000 }, grants: [] };

  function rig(store: Partial<GrantStore> = {}) {
    const writes: McpWrapperGrantsFile[] = [];
    const said: string[] = [];
    let current = some;
    const ledger = new GrantLedger({
      store: {
        read: async () => current,
        write: async file => void writes.push(file),
        ...store,
      },
      snapshot: () => current,
      say: line => said.push(line),
    });
    return { ledger, writes, said, set: (next: McpWrapperGrantsFile) => (current = next) };
  }

  test('loads what was saved', async () => {
    expect(await rig().ledger.load()).toEqual(some);
  });

  test('a damaged file reads as no grants at all, and is said once', async () => {
    const { ledger, said } = rig({ read: async () => 'damaged' });
    expect(await ledger.load()).toEqual(EMPTY_MCP_WRAPPER_GRANTS);
    expect(await ledger.load()).toEqual(EMPTY_MCP_WRAPPER_GRANTS);
    expect(said).toHaveLength(1);
    expect(said[0]).not.toMatch(/[0-9a-f]{64}/u);
  });

  test('a store that throws is a damaged file too', async () => {
    const { ledger, said } = rig({
      read: async () => {
        throw new Error('disk');
      },
    });
    expect(await ledger.load()).toEqual(EMPTY_MCP_WRAPPER_GRANTS);
    expect(said).toHaveLength(1);
  });

  test('changes that arrive together are written once, with the last state', async () => {
    const { ledger, writes, set } = rig();
    ledger.changed();
    set({ format: 1, ports: { a: 1 }, grants: [] });
    ledger.changed();
    ledger.changed();
    await ledger.settled();
    expect(writes).toEqual([{ format: 1, ports: { a: 1 }, grants: [] }]);
    ledger.changed();
    await ledger.settled();
    expect(writes).toHaveLength(2);
  });

  test('a change that arrives while a write is under way is written after it', async () => {
    let release: () => void = () => undefined;
    const writes: number[] = [];
    let count = 0;
    const ledger = new GrantLedger({
      store: {
        read: async () => some,
        write: async () => {
          count += 1;
          const mine = count;
          if (mine === 1) await new Promise<void>(resolve => (release = resolve));
          writes.push(mine);
        },
      },
      snapshot: () => some,
      say: () => undefined,
    });
    ledger.changed();
    await settle();
    ledger.changed();
    release();
    await ledger.settled();
    expect(writes).toEqual([1, 2]);
  });

  test('a write that fails is said once, never thrown, and tried again at the next change', async () => {
    let fail = true;
    const { ledger, said, writes } = rig({
      write: async () => {
        if (fail) throw new Error('disk full');
      },
    });
    ledger.changed();
    await ledger.settled();
    ledger.changed();
    await ledger.settled();
    expect(said).toHaveLength(1);
    fail = false;
    ledger.changed();
    await ledger.settled();
    expect(said).toHaveLength(1);
    expect(writes).toEqual([]);
  });

  test('once stopped it writes nothing more: what is saved stays for the next daemon', async () => {
    const { ledger, writes } = rig();
    ledger.stop();
    ledger.changed();
    await ledger.settled();
    expect(writes).toEqual([]);
  });
});

describe('the grant file in the state home', () => {
  const stateWith = (read: unknown) => {
    const written: unknown[] = [];
    return {
      state: {
        read: async () => read,
        write: async (_def: unknown, value: unknown) => void written.push(value),
      } as never,
      written,
    };
  };

  test('reads what is there, an empty document when nothing is, and "damaged" when it will not read', async () => {
    expect(await new StateGrantStore(stateWith({ ok: true, value: some() }).state).read()).toEqual(some());
    expect(await new StateGrantStore(stateWith({ ok: true, value: undefined }).state).read()).toEqual(
      EMPTY_MCP_WRAPPER_GRANTS,
    );
    expect(await new StateGrantStore(stateWith({ ok: false }).state).read()).toBe('damaged');
  });

  test('writes the document through the state port', async () => {
    const { state, written } = stateWith({ ok: true });
    await new StateGrantStore(state).write(some());
    expect(written).toEqual([some()]);
  });

  function some(): McpWrapperGrantsFile {
    return { format: 1, ports: { a: 5 }, grants: [] };
  }
});
