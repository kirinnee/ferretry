/**
 * The agents' folder and the GitHub client's shim folder over the kernel's REAL roots port on a temp home: files land
 * with the modes asked for, the chain is judged private by what is on disk, and the shim folder keeps to its two scopes.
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
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootsPort } from '@ferretry/kernel/contract';
import { bunSpawn, nodeFs } from '@ferretry/kernel/host';
import { rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import { closedPushSettings } from '../../../daemon/features/launch/closed-push-settings.ts';
import { rootGhShimFolder, rootRunFolder, rootSettingsFolder } from '../../../daemon/adapters/run-folder.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ga-roots-')));
  cleanup.push(() => {
    // A folder narrowed to 0500 must be writable again before it can go.
    for (const folder of ['downloads', 'agent-homes/gh/pane-gh-config'])
      try {
        chmodSync(join(home, 'state/git-accounts', folder), 0o700);
      } catch {
        // not narrowed
      }
    rmSync(home, { recursive: true, force: true });
  });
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
  return { home, downloads, roots, agentHomes: join(home, 'state/git-accounts/agent-homes') };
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
      resolve: () => ({ ok: true, value: '/home/o/.ferretry/state/git-accounts/downloads/.' }),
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

describe('the ferrets’ settings files over the agent-homes root', () => {
  const NAME = 'ferret-f1.gitconfig';
  test('beside the closed pushes, for the owner alone; read back as written, gone when removed', async () => {
    const w = world();
    const folder = rootSettingsFolder(w.roots);
    expect(folder.path).toBe(join(w.agentHomes, 'gh'));
    expect(await folder.isPrivate()).toBe(true);
    expect(mode(folder.path)).toBe(0o700);
    expect(await folder.read(NAME)).toBeUndefined();
    await folder.publish(NAME, '[user]\n', 0o600);
    expect(mode(join(folder.path, NAME))).toBe(0o600);
    expect(await folder.read(NAME)).toBe('[user]\n');
    expect(readdirSync(folder.path)).toEqual([NAME]);
    await folder.remove(NAME);
    await folder.remove(NAME);
    expect(existsSync(join(folder.path, NAME))).toBe(false);
  });
  test('a link in its place is neither read nor written through', async () => {
    const w = world();
    const folder = rootSettingsFolder(w.roots);
    await folder.isPrivate();
    const outside = join(w.home, 'outside');
    writeFileSync(outside, 'mine');
    symlinkSync(outside, join(folder.path, NAME));
    await expect(folder.read(NAME)).rejects.toThrow('not a settings file');
    await folder.publish(NAME, 'theirs', 0o600).catch(() => undefined);
    expect(readFileSync(outside, 'utf8')).toBe('mine');
  });
  test('no other name; a folder others may write is not private; a root that cannot name itself is refused', async () => {
    const w = world();
    const folder = rootSettingsFolder(w.roots);
    for (const name of ['closed-pushes.gitconfig', '../x', 'ferret-a/b.gitconfig', 'shims/gh'])
      await expect(folder.publish(name, 'x', 0o600)).rejects.toThrow('unexpected settings name');
    await folder.isPrivate();
    chmodSync(folder.path, 0o777);
    expect(await folder.isPrivate()).toBe(false);
    const stub = { root: () => ({ resolve: () => ({ ok: false, error: 'outside' }) }) } as never;
    expect(() => rootSettingsFolder(stub)).toThrow('the Git settings folder could not be located');
  });
});

describe('the GitHub client’s shim folder over the agent-homes root', () => {
  test('is private once made, publishes only the shim, and keeps the config folder at the mode asked', async () => {
    const w = world();
    const folder = rootGhShimFolder(w.roots);
    expect(folder.path).toBe(join(w.agentHomes, 'gh'));
    expect(await folder.isPrivate()).toBe(true);
    expect(mode(folder.path)).toBe(0o700);
    await folder.publish('shims/gh', '#!/bin/sh\necho shim\n', 0o755);
    expect(readFileSync(join(folder.path, 'shims/gh'), 'utf8')).toBe('#!/bin/sh\necho shim\n');
    expect(mode(join(folder.path, 'shims/gh'))).toBe(0o755);
    await folder.emptyDirectory('pane-gh-config', 0o700);
    writeFileSync(join(folder.path, 'pane-gh-config/hosts.yml'), 'stale');
    await folder.emptyDirectory('pane-gh-config', 0o500);
    expect(readdirSync(join(folder.path, 'pane-gh-config'))).toEqual([]);
    expect(mode(join(folder.path, 'pane-gh-config'))).toBe(0o500);
  });

  test('holds the closed pushes too, for its owner alone, and they come back when somebody took them away', async () => {
    const w = world();
    const person = mkdtempSync(join(tmpdir(), 'ga-person-'));
    cleanup.push(() => rmSync(person, { recursive: true, force: true }));
    const PATH = process.env.PATH ?? '/usr/bin:/bin';
    const write = closedPushSettings(
      rootGhShimFolder(w.roots),
      async () => [
        {
          id: 'p',
          name: 'p',
          path: '/w',
          accounts: ['a'],
          repos: [{ path: '.', remote: 'https://github.com/acme/app' }],
        } as never,
      ],
      {
        spawn: bunSpawn({ PATH }, () => undefined, {}, { PATH }),
        paths: { home: () => person },
        log: { warn: () => undefined },
      },
      async () => ({ program: Bun.which('git') as string, path: PATH }),
    );
    const file = join(w.agentHomes, 'gh/closed-pushes.gitconfig');
    for (let time = 0; time < 2; time++) {
      expect(await write()).toBe(file);
      expect(readFileSync(file, 'utf8')).toContain('pushInsteadOf = "git@github.com:acme/app"');
      expect(mode(file)).toBe(0o600);
      rmSync(file);
    }
  });

  test('refuses any name but its own, and cannot remove', async () => {
    const w = world();
    const folder = rootGhShimFolder(w.roots);
    await folder.isPrivate();
    await expect(folder.publish('shims/other', 'x', 0o755)).rejects.toThrow('unexpected shim name');
    await expect(folder.emptyDirectory('somewhere', 0o700)).rejects.toThrow('unexpected config folder');
    await expect(folder.remove('shims/gh')).rejects.toThrow('shim removal is not supported');
    expect(readdirSync(w.agentHomes)).toEqual(['gh']);
  });

  test('an emptying that fails is not kept: with the link taken away the next one works and leaves the folder empty at its mode', async () => {
    const w = world();
    const folder = rootGhShimFolder(w.roots);
    await folder.isPrivate();
    const sibling = join(folder.path, 'sibling');
    mkdirSync(sibling);
    writeFileSync(join(sibling, 'keep'), 'keep');
    const config = join(folder.path, 'pane-gh-config');
    symlinkSync(sibling, config);
    await expect(folder.emptyDirectory('pane-gh-config', 0o500)).rejects.toThrow();
    expect(readdirSync(sibling)).toEqual(['keep']);
    rmSync(config);
    await folder.emptyDirectory('pane-gh-config', 0o500);
    expect(readdirSync(config)).toEqual([]);
    expect(mode(config)).toBe(0o500);
    expect(readdirSync(sibling)).toEqual(['keep']);
  });

  test('a roots port that cannot name a scope says the GitHub client is unavailable', () => {
    const refusing = { root: () => ({ resolve: () => ({ ok: false, error: 'outside' }) }) } as unknown as Pick<
      RootsPort,
      'root'
    >;
    expect(() => rootGhShimFolder(refusing)).toThrow('GitHub client unavailable');
  });
});
