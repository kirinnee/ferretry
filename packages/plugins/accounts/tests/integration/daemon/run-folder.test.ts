/**
 * The SSH key agents' folder and the `ssh` shim folder over the kernel's REAL roots port on a temp home: files land
 * with the modes asked for, the chain is judged private by what is on disk, and the shim folder keeps to its one scope.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootsPort } from '@ferretry/kernel/contract';
import { nodeFs } from '@ferretry/kernel/host';
import { rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import { rootSshShimFolder, rootRunFolder } from '../../../daemon/adapters/run-folder.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-roots-')));
  cleanup.push(() => {
    // A folder narrowed to 0500 must be writable again before it can go.
    for (const folder of ['downloads', 'agent-homes/ssh/shims'])
      try {
        chmodSync(join(home, 'state/accounts', folder), 0o700);
      } catch {
        // not narrowed
      }
    rmSync(home, { recursive: true, force: true });
  });
  const downloads = join(home, 'state/accounts/downloads');
  mkdirSync(downloads, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'state/accounts/agent-homes'), { mode: 0o700 });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'accounts', worktrees: `${home}-worktrees` },
    ['downloads', 'agent-homes'],
    () => undefined,
    { setMode: true },
  );
  return { home, downloads, roots, agentHomes: join(home, 'state/accounts/agent-homes') };
}
const mode = (path: string) => statSync(path).mode & 0o777;

describe('the agents’ folder over the downloads root', () => {
  test('its path is the root’s own folder, and it is private while the chain is', async () => {
    const w = world();
    const folder = rootRunFolder(w.roots.root('downloads'));
    expect(folder.path).toBe(w.downloads);
    expect(await folder.isPrivate()).toBe(true);
    chmodSync(w.downloads, 0o777);
    expect(await folder.isPrivate()).toBe(false);
  });

  test('a folder that is gone is "not private", never a throw', async () => {
    const w = world();
    const folder = rootRunFolder(w.roots.root('downloads'));
    rmSync(w.downloads, { recursive: true });
    expect(await folder.isPrivate()).toBe(false);
  });

  test('publish writes a file with exactly its mode; remove deletes it, and a name that is not there is fine', async () => {
    const w = world();
    const folder = rootRunFolder(w.roots.root('downloads'));
    await folder.publish('known_hosts', 'github.com ssh-ed25519 AAAA\n', 0o600);
    expect(readFileSync(join(w.downloads, 'known_hosts'), 'utf8')).toBe('github.com ssh-ed25519 AAAA\n');
    expect(mode(join(w.downloads, 'known_hosts'))).toBe(0o600);
    await folder.publish('known_hosts', 'replaced\n', 0o644);
    expect(readFileSync(join(w.downloads, 'known_hosts'), 'utf8')).toBe('replaced\n');
    expect(mode(join(w.downloads, 'known_hosts'))).toBe(0o644);
    await folder.remove('known_hosts');
    expect(existsSync(join(w.downloads, 'known_hosts'))).toBe(false);
    await folder.remove('known_hosts');
    await folder.remove('github-1.sock');
  });

  test('emptyDirectory makes a missing folder, clears what is in one, and leaves it at the mode asked', async () => {
    const w = world();
    const folder = rootRunFolder(w.roots.root('downloads'));
    await folder.emptyDirectory('gnupg', 0o700);
    expect(readdirSync(join(w.downloads, 'gnupg'))).toEqual([]);
    expect(mode(join(w.downloads, 'gnupg'))).toBe(0o700);
    writeFileSync(join(w.downloads, 'gnupg', 'S.keyring'), 'old');
    writeFileSync(join(w.downloads, 'gnupg', 'pubring'), 'old');
    await folder.emptyDirectory('gnupg', 0o500);
    expect(readdirSync(join(w.downloads, 'gnupg'))).toEqual([]);
    expect(mode(join(w.downloads, 'gnupg'))).toBe(0o500);
    chmodSync(join(w.downloads, 'gnupg'), 0o700);
  });

  test('a root that REFUSES the chain check (it throws) reads as "not private", never a throw', async () => {
    const refusing = {
      resolve: () => ({ ok: true, value: '/home/o/.ferretry/state/accounts/downloads/.' }),
      checkPrivateChain: async () => {
        throw new Error('outside');
      },
    } as never;
    expect(await rootRunFolder(refusing).isPrivate()).toBe(false);
  });

  test('a root that cannot name its own folder is refused up front', () => {
    const stub = { resolve: () => ({ ok: false, error: 'outside' }) } as never;
    expect(() => rootRunFolder(stub)).toThrow('the agent folder could not be located');
  });
});

describe('the ssh shim folder over the agent-homes root', () => {
  test('is private once made, and publishes only the one shim, executable', async () => {
    const w = world();
    const folder = rootSshShimFolder(w.roots);
    expect(folder.path).toBe(join(w.agentHomes, 'ssh'));
    expect(await folder.isPrivate()).toBe(true);
    expect(mode(folder.path)).toBe(0o700);
    await folder.publish('shims/ssh', '#!/bin/sh\necho shim\n', 0o755);
    expect(readFileSync(join(folder.path, 'shims/ssh'), 'utf8')).toBe('#!/bin/sh\necho shim\n');
    expect(mode(join(folder.path, 'shims/ssh'))).toBe(0o755);
  });

  test('refuses any other name, cannot remove and has no emptied folder', async () => {
    const w = world();
    const folder = rootSshShimFolder(w.roots);
    await folder.isPrivate();
    await expect(folder.publish('shims/other', 'x', 0o755)).rejects.toThrow('unexpected shim name');
    await expect(folder.emptyDirectory('somewhere', 0o700)).rejects.toThrow('no emptied directory');
    await expect(folder.remove('shims/ssh')).rejects.toThrow('shim removal is not supported');
    expect(readdirSync(w.agentHomes)).toEqual(['ssh']);
  });

  test('a roots port that cannot name a scope says the ssh shim folder could not be located', () => {
    const refusing = { root: () => ({ resolve: () => ({ ok: false, error: 'outside' }) }) } as unknown as Pick<
      RootsPort,
      'root'
    >;
    expect(() => rootSshShimFolder(refusing)).toThrow('ssh shim folder could not be located');
  });
});
