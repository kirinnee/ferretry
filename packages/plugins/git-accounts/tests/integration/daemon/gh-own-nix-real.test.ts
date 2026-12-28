/**
 * A computer set up by Ferretry's own Nix way: `gh` and `git` stand ONLY behind `~/.local/share/ferretry/nix/now/bin`, a link into the Nix
 * store. The locator over the kernel's real lookup, fence and binding on real files: a `gh` the setup installed runs, and a link that leads
 * anywhere but into the store does not. The store itself is a folder of the test, shown to the kernel's own functions at its real place.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFs } from '@ferretry/kernel/host';
import { bindProgram } from '../../../../../core/kernel/host/paths.ts';
import { whichCommand } from '../../../../../core/kernel/host/which.ts';
import { ghLocator } from '../../../daemon/lib/gh-locator.ts';

const clean: string[] = [];
afterEach(() => {
  for (const path of clean.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** Ferretry's own copy of `gh` has rows of its own (`own-gh-real.test.ts`); asked here, it means that the computer's was not taken. */
const notOurs = {
  program: async () => {
    throw new Error('the gh of this computer was not taken');
  },
};

/** A person's home whose programs came from our own Nix profile, and nothing on the system. */
function computer(own = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gh-own-nix-')));
  clean.push(root);
  const home = join(root, 'home');
  const store = join(root, 'store');
  const now = join(home, '.local/share/ferretry/nix/now/bin');
  mkdirSync(now, { recursive: true });
  const put = (name: string, at = join(store, `made-up-${name}`, 'bin')) => {
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    symlinkSync(join(at, name), join(now, name));
  };
  /** The test's store as the kernel sees it: at `/nix/store`. */
  const shown = (path: string) => (path.startsWith(`${store}/`) ? `/nix/store/${path.slice(store.length + 1)}` : path);
  const real = (path: string) => (path.startsWith('/nix/store/made-up-') ? join(store, path.slice(11)) : path);
  const node = nodeFs(() => crypto.randomUUID());
  const fs = {
    realpath: async (path: string) => shown(await node.realpath(real(path))),
    identity: async (path: string) => await node.identity(real(path)),
    writable: async (path: string) => await node.writable(real(path)),
  };
  const ports = {
    home: () => home,
    daemonPath: () => '/nowhere',
    // Only this home is searched: a `gh` of the computer the test runs on says nothing here.
    which: async (name: string, options: { readonly directories: readonly string[] }) =>
      await whichCommand(
        name,
        { path: '', directories: options.directories.filter(folder => folder.startsWith(home)) },
        async path => {
          accessSync(path, constants.X_OK);
          return true;
        },
      ),
    stateHomeHolding: async (path: string) =>
      own && (path === `${home}/.ferretry` || path.startsWith(`${home}/.ferretry/`)) ? `${home}/.ferretry` : undefined,
    bindProgram: async (path: string) => await bindProgram(fs, path),
  };
  return { home, put, locate: ghLocator(ports, notOurs) };
}

describe('gh from the setup’s own Nix way', () => {
  test('is the gh a ferret in a linked project runs, with the git beside it', async () => {
    const { put, locate } = computer();
    put('gh');
    put('git');
    const launch = await locate();
    expect(launch.program).toBe('/nix/store/made-up-gh/bin/gh');
    expect(launch.path).toBe('/nix/store/made-up-git/bin:/nix/store/made-up-gh/bin:/usr/bin:/bin');
    expect(await launch.verify()).toBe(true);
  });

  test('a second Ferretry with a home of its own does not take it', async () => {
    const { put, locate } = computer(false);
    put('gh');
    put('git');
    await expect(locate()).rejects.toThrow('git cannot run: no git program was found');
  });

  test('a link in our folder that leads to a file in the home is no gh', async () => {
    const { home, put, locate } = computer();
    put('gh', join(home, 'bin'));
    put('git');
    await expect(locate()).rejects.toThrow('the gh of this computer was not taken');
  });
});
