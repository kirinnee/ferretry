import { expect, test } from 'bun:test';
import { DEFAULT_GATE_CONFIG } from '@ferretry/core-gate/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import { fixedClock } from '@ferretry/kernel/testing';
import { PAIRING_REDIRECT_STALE_AFTER_MS, PairingRedirectsFile } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import type { PairingRedirectStatePort } from '../../../daemon/adapters/pairing/boot-redirect-sweep.ts';
import {
  type PairingRedirectWriteState,
  stateRedirectWriter,
} from '../../../daemon/adapters/pairing/redirect-writer.ts';
import manifest from '../../../manifest.ts';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  createPairingRedirectPage,
  type PairingRedirectCliStatePort,
} from '../../../cli/adapters/pair/browser-opener.ts';
import { sweepPairingRedirectState as cliSweep } from '../../../cli/adapters/pairing-redirect-sweep.ts';

/** `held`: the daemon is already running, so it holds the home lock the whole time (as it does after boot). */
function fixture(options: { readonly held?: boolean } = {}) {
  const clock = fixedClock('2026-11-06T09:00:00.000Z');
  const nodes = new Map<string, { kind: 'file' | 'directory' | 'symlink'; modifiedMs: number }>();
  const calls: string[] = [];
  const warnings: string[] = [];
  let locked = options.held === true;
  const check = () => {
    expect(locked).toBe(true);
  };
  const state: PairingRedirectStatePort = {
    ...new MemoryStateFolder().port([PairingRedirectsFile]),
    list: async file => {
      check();
      expect(file.name).toBe(PairingRedirectsFile.name);
      calls.push('list');
      return [...nodes.keys()].filter(name => !name.includes('/'));
    },
    stat: async (_file, name) => {
      check();
      calls.push(`stat:${name}`);
      return nodes.get(name);
    },
    remove: async (_file, name) => {
      check();
      if (nodes.get(name as string)?.kind !== 'file') throw new Error('only regular files');
      calls.push(`unlink:${name}`);
      nodes.delete(name as string);
    },
    removeEmptyDirectory: async (_file, name) => {
      check();
      if ([...nodes.keys()].some(path => path.startsWith(`${name}/`))) throw new Error('directory is not empty');
      calls.push(`rmdir:${name}`);
      nodes.delete(name);
    },
  };
  const kernel = { clock, state, log: { warn: (message: string) => warnings.push(message) } } as unknown as KernelPorts;
  const context = {
    manifest,
    kernel,
    needs: {
      gate: { policy: () => DEFAULT_GATE_CONFIG },
      asks: { registerSource: () => undefined, find: async () => ({ rows: [] }) },
    },
    uses: { connections: { current: () => undefined } },
    hooks: { provider: () => 'unavailable' },
  } as unknown as DaemonContext<typeof manifest>;
  if (daemon.build === undefined) throw new Error('daemon must build');
  const half = daemon.build(context);
  return {
    nodes,
    calls,
    clock,
    state,
    kernel,
    warnings,
    half,
    underLock: async (run: () => Promise<void>) => {
      locked = true;
      await run();
      locked = false;
    },
    boot: async () => {
      locked = true;
      await half.beforeListen?.(context);
      locked = false;
      calls.push('listen');
    },
  };
}

test('P106 daemon build exposes a boot sweep that removes stale pages under the home lock before listen', async () => {
  const f = fixture();
  const old = { kind: 'directory' as const, modifiedMs: f.clock.nowMs() - 30_001 };
  const page = { ...old, kind: 'file' as const };
  f.nodes.set('pair-open-Ab1234', old);
  f.nodes.set('pair-open-Ab1234/pairing.html', page);
  f.nodes.set('pair-open-Empty1', old);
  f.nodes.set('pair-open-Fresh1', old);
  f.nodes.set('pair-open-Fresh1/pairing.html', { ...page, modifiedMs: f.clock.nowMs() - 30_000 });
  f.nodes.set('pair-open-Links1', { ...old, kind: 'symlink' });
  f.nodes.set('pair-open-PageL1', old);
  f.nodes.set('pair-open-PageL1/pairing.html', { ...page, kind: 'symlink' });
  f.nodes.set('pair-open-Extra1', old);
  f.nodes.set('pair-open-Extra1/pairing.html', page);
  f.nodes.set('pair-open-Extra1/notes', page);
  f.nodes.set('pair-open-near-miss', old);
  expect(f.calls).toEqual([]);
  expect(typeof f.half.beforeListen).toBe('function');
  await f.boot();
  expect(f.nodes.has('pair-open-Ab1234')).toBe(false);
  expect(f.nodes.has('pair-open-Empty1')).toBe(false);
  expect(f.nodes.has('pair-open-Fresh1/pairing.html')).toBe(true);
  expect(f.nodes.has('pair-open-Links1')).toBe(true);
  expect(f.nodes.has('pair-open-PageL1/pairing.html')).toBe(true);
  expect(f.nodes.has('pair-open-Extra1/notes')).toBe(true);
  expect(f.nodes.has('pair-open-Extra1')).toBe(true);
  expect(f.nodes.has('pair-open-near-miss')).toBe(true);
  expect(f.calls).not.toContain('stat:pair-open-Links1/pairing.html');
  expect(f.calls.at(-1)).toBe('listen');
  expect(f.warnings).toEqual([]);
});

test('P106 daemon boot treats an absent redirect tree as a no-op', async () => {
  const f = fixture();
  f.state.list = async () => {
    throw new Error('absent');
  };
  await f.boot();
  expect(f.calls).toEqual(['listen']);
});

function writable(f: ReturnType<typeof fixture>) {
  const state: PairingRedirectCliStatePort & PairingRedirectStatePort & PairingRedirectWriteState = {
    ...f.state,
    createPrivateDirectory: async (file, name) => {
      expect(file.name).toBe(PairingRedirectsFile.name);
      if (f.nodes.has(name)) throw new Error('already exists');
      f.nodes.set(name, { kind: 'directory', modifiedMs: f.clock.nowMs() });
    },
    write: async (file, value, name) => {
      expect(file.name).toBe(PairingRedirectsFile.name);
      expect(value).toBeInstanceOf(Uint8Array);
      f.nodes.set(name as string, { kind: 'file', modifiedMs: f.clock.nowMs() });
    },
    pathOf: (file, name) => `/fixture/state/access/${file.path.replace('*', name ?? '')}`,
  };
  return state;
}

test('P106 CLI writes the same private opaque tree that daemon boot and the next pair sweep', async () => {
  const f = fixture();
  const state = writable(f);
  // The daemon makes the page; its own writer runs here over the same fixture state.
  const cli = { state, make: (made: string) => stateRedirectWriter(state, f.clock).write(made) };
  const page = await createPairingRedirectPage(cli, '<html>fixture</html>');
  expect(page.file).toMatch(/^\/fixture\/state\/access\/pairing-redirects\/pair-open-[A-Za-z0-9]{6}\/pairing.html$/u);
  expect(PairingRedirectsFile.mode).toBe(0o600);
  await f.boot();
  expect(f.nodes.size).toBe(2);
  await f.clock.advance(30_001);
  await f.underLock(async () => await cliSweep(state, f.clock.nowMs()));
  expect(f.nodes.size).toBe(0);
  await createPairingRedirectPage(cli, '<html>fixture</html>');
  await f.clock.advance(30_001);
  await f.boot();
  expect(f.nodes.size).toBe(0);
});

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test('P106 the daemon removes a page nobody collected on its own timer, once it is older than the stale age', async () => {
  const f = fixture({ held: true });
  const writer = stateRedirectWriter(writable(f), f.clock);
  // A lost 201 / a killed CLI / an FY_HOME mismatch: nothing but the daemon ever removes this page.
  const directory = await writer.write('<html>fake page</html>');
  const page = `${directory}/pairing.html`;
  expect(f.nodes.has(page)).toBe(true);
  await f.clock.advance(PAIRING_REDIRECT_STALE_AFTER_MS);
  await flush();
  // Exactly the stale age is not yet stale: a page this young may still be on its way to a browser.
  expect(f.nodes.has(page)).toBe(true);
  await f.clock.advance(1);
  await flush();
  expect(f.nodes.has(page)).toBe(false);
  expect(f.nodes.has(directory)).toBe(false);
  expect(f.warnings).toEqual([]);
});

test('P106 the daemon timer leaves a younger page alone and takes it on its own turn', async () => {
  const f = fixture({ held: true });
  const writer = stateRedirectWriter(writable(f), f.clock);
  const first = await writer.write('<html>first</html>');
  await f.clock.advance(20_000);
  const second = await writer.write('<html>second</html>');
  await f.clock.advance(10_001);
  await flush();
  expect(f.nodes.has(`${first}/pairing.html`)).toBe(false);
  expect(f.nodes.has(`${second}/pairing.html`)).toBe(true);
  await f.clock.advance(20_000);
  await flush();
  expect(f.nodes.size).toBe(0);
});

test('P106 the daemon timer is harmless when the CLI already took the page away', async () => {
  const f = fixture({ held: true });
  const state = writable(f);
  const directory = await stateRedirectWriter(state, f.clock).write('<html>fake</html>');
  await state.remove(PairingRedirectsFile, `${directory}/pairing.html`);
  await state.removeEmptyDirectory(PairingRedirectsFile, directory);
  await f.clock.advance(PAIRING_REDIRECT_STALE_AFTER_MS + 1);
  await flush();
  expect(f.nodes.size).toBe(0);
});
