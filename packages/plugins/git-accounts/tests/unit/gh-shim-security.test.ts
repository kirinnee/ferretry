import { afterEach, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { testClient, tmpRunFolder } from './run-folder.ts';
import { closeGhConfig } from '../../daemon/features/gh-shim/shim.ts';
import { rootGhShimFolder } from '../../daemon/adapters/run-folder.ts';
import { nodeFs } from '@ferretry/kernel/host';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { ghShimLaunchSources } from '../support/gh-shim-daemon-rig.ts';

// The two cases that need the written shim to run (a linked pane's own client, a client replaced after the preflight) are
// tests/integration/daemon/gh-shim-security-real.test.ts.

const clean: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of clean.splice(0).reverse()) await undo();
});
const scratch = () => {
  const path = mkdtempSync(join(tmpdir(), 'g21-security-'));
  clean.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};
const source = ghShimLaunchSources(clean);

test('MUST 1: a planted client earlier on daemon PATH is refused without executing it', async () => {
  const bin = scratch();
  const marker = join(bin, 'executed');
  const client = join(bin, 'fy');
  writeFileSync(client, `#!/bin/sh\nprintf executed > '${marker}'\n`, { mode: 0o755 });
  const run = await source([client, '/synthetic-installed/fy']);
  await expect(run.parts()).rejects.toThrow('GitHub client unavailable');
  expect(run.required()).toBe(true);
  expect(existsSync(marker)).toBe(false);
});

test('MUST 3: failed discovery with an old shim on the inherited PATH refuses the launch', async () => {
  const folder = tmpRunFolder();
  const marker = join(folder.path, 'old-shim-executed');
  mkdirSync(join(folder.path, 'shims'));
  writeFileSync(join(folder.path, 'shims/gh'), `#!/bin/sh\nprintf executed > '${marker}'\n`, { mode: 0o755 });
  const run = await source([], folder);
  await expect(run.parts()).rejects.toThrow('GitHub client unavailable');
  expect(run.required()).toBe(true);
  expect(existsSync(marker)).toBe(false);
});

test('S1: an unlinked project keeps a closed GH_CONFIG_DIR when client discovery fails', async () => {
  const run = await source([], tmpRunFolder(), false);
  expect(await run.parts()).toEqual([
    { kind: 'pane-env', plugin: 'git-accounts', env: { GH_CONFIG_DIR: `${run.folder.path}/pane-gh-config` } },
  ]);
  expect(readdirSync(join(run.folder.path, 'pane-gh-config'))).toEqual([]);
  expect(statSync(join(run.folder.path, 'pane-gh-config')).mode & 0o777).toBe(0o500);
});

test('S1: failed shim publication still empties and closes the unlinked pane config', async () => {
  const folder = tmpRunFolder();
  await folder.emptyDirectory('pane-gh-config', 0o700);
  writeFileSync(join(folder.path, 'pane-gh-config/hosts.yml'), 'synthetic-stale-sign-in');
  folder.publish = async () => {
    throw new Error('synthetic publication failure');
  };
  const run = await source(['/synthetic-installed/fy'], folder, false, async path => testClient(path));
  expect(await run.parts()).toEqual([
    { kind: 'pane-env', plugin: 'git-accounts', env: { GH_CONFIG_DIR: `${folder.path}/pane-gh-config` } },
  ]);
  expect(readdirSync(join(folder.path, 'pane-gh-config'))).toEqual([]);
  expect(statSync(join(folder.path, 'pane-gh-config')).mode & 0o777).toBe(0o500);
});

test('S1: an unlinked launch refuses when the closed config itself cannot be prepared', async () => {
  const folder = tmpRunFolder();
  folder.emptyDirectory = async () => {
    throw new Error('synthetic config failure at /secret/path');
  };
  const run = await source([], folder, false);
  // Fails closed on purpose, in plain words a person can act on: no path, no error text.
  const refusal = await run.parts().catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(LaunchRefusal);
  expect((refusal as Error).message).toBe(
    'This ferret was not started: its GitHub settings could not be made ready. Start it again.',
  );
  expect((refusal as Error).message).not.toContain('/secret/path');
});

test('S1: a folder that is not private refuses an unlinked launch with the same plain sentence', async () => {
  const folder = tmpRunFolder();
  folder.isPrivate = async () => false;
  const run = await source([], folder, false);
  await expect(run.parts()).rejects.toThrow('GitHub settings could not be made ready. Start it again.');
});

function managed() {
  const home = scratch();
  const downloads = join(home, 'state/git-accounts/downloads');
  mkdirSync(downloads, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'state/git-accounts/agent-homes'), { mode: 0o700 });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'git-accounts', worktrees: `${home}-worktrees` },
    ['downloads', 'agent-homes'],
    () => undefined,
    { setMode: true },
  );
  return { folder: rootGhShimFolder(roots), downloads };
}

test('MUST 2: symlinked siblings in downloads cannot redirect shim publication or config cleanup', async () => {
  const { folder, downloads } = managed();
  const sibling = join(downloads, 'sibling');
  mkdirSync(sibling);
  writeFileSync(join(sibling, 'keep'), 'sibling-fixture');
  symlinkSync(sibling, join(downloads, 'shims'));
  symlinkSync(sibling, join(downloads, 'pane-gh-config'));
  expect(await folder.isPrivate()).toBe(true);
  await folder.publish('shims/gh', 'managed-shim', 0o755);
  expect(readdirSync(sibling)).toEqual(['keep']);
  await folder.emptyDirectory('pane-gh-config', 0o500);
  expect(readdirSync(sibling)).toEqual(['keep']);
  expect(readFileSync(join(sibling, 'keep'), 'utf8')).toBe('sibling-fixture');
  expect(readFileSync(join(folder.path, 'shims/gh'), 'utf8')).toBe('managed-shim');
  expect(statSync(join(folder.path, 'pane-gh-config')).mode & 0o777).toBe(0o500);
});

test('MUST 2: config swapped after listing stays confined to the held managed directory', async () => {
  const { folder } = managed();
  expect(await folder.isPrivate()).toBe(true);
  await folder.emptyDirectory('pane-gh-config', 0o500);
  const config = join(folder.path, 'pane-gh-config');
  const sibling = join(folder.path, 'sibling');
  mkdirSync(sibling);
  writeFileSync(join(sibling, 'same-name'), 'keep-sibling');
  chmodSync(config, 0o700);
  writeFileSync(join(config, 'same-name'), 'remove-managed');
  const disk = nodeFs(() => crypto.randomUUID());
  const home = folder.path.slice(0, folder.path.indexOf('/state/'));
  let swapped = false;
  const roots = rootsPortFor(
    {
      ...disk,
      list: async path => {
        const names = await disk.list(path);
        if (!swapped && names.includes('same-name')) {
          swapped = true;
          renameSync(config, `${config}-held`);
          symlinkSync(sibling, config);
        }
        return names;
      },
    },
    { home, plugin: 'git-accounts', worktrees: `${home}-worktrees` },
    ['downloads', 'agent-homes'],
    () => undefined,
    { setMode: true },
  );
  const raced = rootGhShimFolder(roots);
  await raced.emptyDirectory('pane-gh-config', 0o500).catch(() => undefined);
  expect(swapped).toBe(true);
  expect(readFileSync(join(sibling, 'same-name'), 'utf8')).toBe('keep-sibling');
});

test('MUST 2: symlinked managed bases are refused even when the target is a sibling', async () => {
  const { folder } = managed();
  await folder.isPrivate();
  const sibling = join(folder.path, 'sibling');
  mkdirSync(sibling);
  writeFileSync(join(sibling, 'keep'), 'keep');
  symlinkSync(sibling, join(folder.path, 'shims'));
  symlinkSync(sibling, join(folder.path, 'pane-gh-config'));
  await expect(folder.publish('shims/gh', 'must-not-land', 0o755)).rejects.toThrow();
  await expect(folder.emptyDirectory('pane-gh-config', 0o500)).rejects.toThrow();
  expect(readdirSync(sibling)).toEqual(['keep']);
});

test('a closing that fails says so in ONE fixed log line: the error class only, never its text or a path', async () => {
  const lines: { message: string; context: unknown }[] = [];
  const log = { warn: (message: string, context?: unknown) => void lines.push({ message, context }) };
  const broken = tmpRunFolder();
  broken.emptyDirectory = async () => {
    throw new TypeError('synthetic failure at /secret/path');
  };
  await expect(closeGhConfig(broken, log)).rejects.toThrow('synthetic failure');
  const notPrivate = tmpRunFolder();
  notPrivate.isPrivate = async () => false;
  await expect(closeGhConfig(notPrivate, log)).rejects.toBeInstanceOf(LaunchRefusal);
  const odd = tmpRunFolder();
  odd.emptyDirectory = async () => {
    throw 'not an error object';
  };
  await expect(closeGhConfig(odd, log)).rejects.toBe('not an error object');
  const note = 'git-accounts: the closed gh config could not be made ready';
  expect(lines).toEqual([
    { message: note, context: { reason: 'TypeError' } },
    { message: note, context: { reason: 'LaunchRefusal' } },
    { message: note, context: { reason: 'unknown' } },
  ]);
  expect(JSON.stringify(lines)).not.toContain('/secret/path');
  for (const folder of [broken, notPrivate, odd]) folder.destroy();
});
