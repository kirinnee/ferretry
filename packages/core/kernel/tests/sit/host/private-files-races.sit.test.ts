import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { RootHandle } from '../../../contract/ports.ts';
import { type HostFs, nodeFs } from '../../../host/adapters/node-fs.ts';
import { RootError, rootsPortFor } from '../../../host/roots.ts';
import { platformRootPinner } from '../../../host/adapters/pinned/index.ts';
import { pinCreated } from '../../../host/fence-guard.ts';
import { PinRegistry } from '../../../host/pins.ts';

const parents: string[] = [];
// Hold both the clear-folder window and the index interval open throughout each attack.
beforeEach(() => {
  spyOn(performance, 'now').mockReturnValue(1_000);
});
afterEach(async () => {
  mock.restore();
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const REAL = nodeFs(() => 'r');
const PRIVATE = ['state/ferrets/sessions/*/environment.json'];
const RECHECK_MS = 5_000;

async function layout() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-private-clear-window-`));
  parents.push(parent);
  const home = `${parent}/home`;
  const base = `${home}/state/codex/agent-homes/F1`;
  const session = `${home}/state/ferrets/sessions/S1`;
  const alias = `${base}/alias`;
  for (const folder of [alias, session]) await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(`${alias}/environment.json`, 'FAKE-public-control');
  await writeFile(`${base}/own.txt`, 'FAKE-own');
  return { home, base, session, alias };
}

/** The same disk seam as private-files-alias.test.ts: a bind keeps device:inode and its visible path. */
function bind(base: HostFs, target: () => { alias: string; source: string } | undefined): HostFs {
  return new Proxy(base, {
    get(disk, key) {
      const member = (disk as never)[key] as unknown;
      if (typeof member !== 'function' || key === 'symlink') return member;
      return async (...args: unknown[]) => {
        const mount = target();
        const mapped = args.map(arg =>
          mount !== undefined && typeof arg === 'string' && (arg === mount.alias || arg.startsWith(`${mount.alias}/`))
            ? `${mount.source}${arg.slice(mount.alias.length)}`
            : arg,
        );
        const answer = await (member as (...values: unknown[]) => Promise<unknown>).apply(disk, mapped);
        return mount !== undefined &&
          mapped[0] !== args[0] &&
          key === 'realpath' &&
          typeof answer === 'string' &&
          (answer === mount.source || answer.startsWith(`${mount.source}/`))
          ? `${mount.alias}${answer.slice(mount.source.length)}`
          : answer;
      };
    },
  });
}

const readOf = async (root: RootHandle, relative: string): Promise<string> => {
  const path = root.resolve(relative);
  if (!path.ok) throw new Error(path.error);
  try {
    return `served:${await root.readText(path.value)}`;
  } catch (error) {
    if (!(error instanceof RootError)) throw error;
    return `refused:${error.refusal}`;
  }
};

test('PROBE r1: kept walk sees K1, fresh walk sees K0, post-open check reuses committed K1', async () => {
  const l = await layout();
  const added = `${l.session}-new`;
  let mount: { alias: string; source: string } | undefined;
  let phase: 'idle' | 'attack' = 'idle';
  let stage = 0;
  const trace: string[] = [];
  const hooked: HostFs = new Proxy(REAL, {
    get(disk, key) {
      const member = (disk as never)[key] as unknown;
      if (typeof member !== 'function') return member;
      return async (...args: unknown[]) => {
        if (phase === 'attack') {
          trace.push(`${String(key)} ${String(args[0]).replace(l.home, '~')}${mount ? ' [K1 mounted]' : ''}`);
          if (stage === 1 && key === 'realpath' && args[0] === l.home) {
            // The kept walk saw the changed folder K1; the mandatory fresh look begins: swap original K0 back.
            mount = undefined;
            stage = 2;
            trace.push('>>> swapped K0 back at fresh look');
          }
        }
        return await (member as (...v: unknown[]) => Promise<unknown>).apply(disk, args);
      };
    },
  });
  const bound = bind(hooked, () => mount);
  const fs: HostFs = new Proxy(bound, {
    get(disk, key) {
      const member = (disk as never)[key] as unknown;
      if (typeof member !== 'function') return member;
      return async (...args: unknown[]) => {
        if (phase === 'attack' && stage === 0 && key === 'identity' && args[0] === l.alias && mount !== undefined)
          stage = 1;
        if (phase === 'attack' && stage === 2 && key === 'realpath' && args[0] === `${l.alias}/environment.json`) {
          stage = 3;
          // After the fresh check accepted the original folder: the attacker swaps the new private folder in again.
          mount = { alias: l.alias, source: added };
          trace.push('>>> swapped K1 back before open');
        }
        return await (member as (...v: unknown[]) => Promise<unknown>).apply(disk, args);
      };
    },
  });
  const port = rootsPortFor(
    fs,
    { home: l.home, plugin: 'codex', worktrees: `${l.home}-worktrees` },
    ['agent-homes'],
    () => undefined,
    { privateFiles: PRIVATE, privateRecheckMs: RECHECK_MS },
  );
  const root = port.root('agent-homes', { subfolder: 'F1' });
  expect(await readOf(root, 'alias/environment.json')).toBe('served:FAKE-public-control');
  await mkdir(added, { mode: 0o700 });
  await writeFile(`${added}/environment.json`, 'FAKE-new-private-folder', { mode: 0o600 });
  // ATTACK: fresh state — a NEW layout would be cleaner, but memory from the refused control is never committed.
  mount = { alias: l.alias, source: added };
  phase = 'attack';
  const result = await readOf(root, 'alias/environment.json');
  phase = 'idle';
  expect(result).toBe('refused:fenced');
});

test('SEC-PF2 the opened private descriptor is refused even when the post-open path rewalk sees a public leaf', async () => {
  const l = await layout();
  const secret = l.session + '/environment.json';
  const publicFile = l.alias + '/environment.json';
  await writeFile(secret, 'FAKE-opened-private', { mode: 0o600 });
  const privateIdentity = await REAL.identity(secret);
  let opened = false,
    checked = false;
  const fs: HostFs = {
    ...REAL,
    openRead: async path => {
      if (path !== publicFile) return await REAL.openRead(path);
      opened = true;
      return await REAL.openRead(secret);
    },
    identity: async path => {
      if (opened && !checked && path === publicFile) {
        checked = true;
        return privateIdentity;
      }
      return await REAL.identity(path);
    },
  };
  const root = rootsPortFor(
    fs,
    { home: l.home, plugin: 'codex', worktrees: l.home + '-worktrees' },
    ['agent-homes'],
    () => undefined,
    { privateFiles: PRIVATE },
  ).root('agent-homes', { subfolder: 'F1' });
  expect(await readOf(root, 'alias/environment.json')).toBe('refused:fenced');
  expect(opened).toBe(true);
});

test('SEC-PF2 a retained internal pin asks the current private index on its next open', async () => {
  const l = await layout(),
    fs = nodeFs(() => crypto.randomUUID());
  const root = rootsPortFor(
    fs,
    { home: l.home, plugin: 'codex', worktrees: `${l.home}-worktrees` },
    ['agent-homes'],
    () => undefined,
    { privateFiles: PRIVATE, privateRecheckMs: RECHECK_MS, pins: new PinRegistry(() => platformRootPinner()) },
  ).root('agent-homes', { subfolder: 'F1' });
  const at = root.resolve('.');
  if (!at.ok) throw new Error(at.error);
  const pin = await root.pin(at.value);
  try {
    const control = await pin.open('own.txt');
    await control.close();
    await writeFile(`${l.session}/environment.json`, 'FAKE-new-private');
    await pinCreated(fs, l.home, PRIVATE, 'ferrets/sessions/S1/environment.json', RECHECK_MS);
    await link(`${l.session}/environment.json`, `${l.base}/borrowed.txt`);
    expect(await pin.fenced(['borrowed.txt'])).toEqual([true]);
    await expect(pin.open('borrowed.txt')).rejects.toBeInstanceOf(RootError);
    const stillPublic = await pin.open('own.txt');
    await stillPublic.close();
  } finally {
    await pin.close();
  }
});
