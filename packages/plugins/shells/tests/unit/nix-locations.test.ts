import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { nixLocator } from '../../daemon/lib/nix-locator.ts';
import { nixDirectories } from '../../daemon/lib/nix-locations.ts';

describe('where nix is looked for', () => {
  test('every place the installers and NixOS put it, in order, by absolute folder', () => {
    expect(nixDirectories({ home: '/home/me', xdgStateHome: '/state', user: 'me' })).toEqual([
      '/nix/var/nix/profiles/default/bin',
      '/home/me/.nix-profile/bin',
      '/state/nix/profile/bin',
      '/run/current-system/sw/bin',
      '/etc/profiles/per-user/me/bin',
    ]);
  });

  test('no XDG_STATE_HOME means ~/.local/state; a trailing slash on home is dropped', () => {
    expect(nixDirectories({ home: '/home/me/' })).toEqual([
      '/nix/var/nix/profiles/default/bin',
      '/home/me/.nix-profile/bin',
      '/home/me/.local/state/nix/profile/bin',
      '/run/current-system/sw/bin',
    ]);
  });

  test('a relative home or state folder and an odd user name leave those folders out, never throw', () => {
    expect(nixDirectories({ home: 'relative', xdgStateHome: 'also/relative', user: '../root' })).toEqual([
      '/nix/var/nix/profiles/default/bin',
      '/run/current-system/sw/bin',
    ]);
  });
});

/** A kernel whose disk holds exactly `executables`, and whose environment is `env`. */
function kernelWith(executables: () => readonly string[], env: Record<string, string> = {}) {
  const asked: (readonly string[] | undefined)[] = [];
  const kernel = {
    paths: {
      home: () => '/home/me',
      which: async (name: string, options?: { readonly directories?: readonly string[] }) => {
        asked.push(options?.directories);
        return (
          (options?.directories ?? []).map(directory => `${directory}/${name}`).find(p => executables().includes(p)) ??
          undefined
        );
      },
    },
    spawn: {
      run: async (_program: string, args: readonly string[]) => {
        const value = env[args[0] ?? ''];
        return { exitCode: value === undefined ? 1 : 0, signal: null, stdout: `${value ?? ''}\n`, stderr: '' };
      },
    },
  } as unknown as Pick<KernelPorts, 'paths' | 'spawn'>;
  return { kernel, asked };
}

describe('the nix locator', () => {
  for (const found of [
    '/nix/var/nix/profiles/default/bin/nix',
    '/home/me/.nix-profile/bin/nix',
    '/home/me/.local/state/nix/profile/bin/nix',
    '/run/current-system/sw/bin/nix',
    '/etc/profiles/per-user/me/bin/nix',
  ]) {
    test(`a nix at ${found} is answered by that absolute path`, async () => {
      const { kernel } = kernelWith(() => [found], { USER: 'me' });
      expect(await nixLocator(kernel)()).toBe(found);
    });
  }

  test('a nix installed after the first look is found by the next one, with no restart', async () => {
    let disk: readonly string[] = [];
    const { kernel } = kernelWith(() => disk, { USER: 'me' });
    const locate = nixLocator(kernel);
    expect(await locate()).toBe('nix');
    disk = ['/nix/var/nix/profiles/default/bin/nix'];
    expect(await locate()).toBe('/nix/var/nix/profiles/default/bin/nix');
  });

  test('no nix anywhere answers the bare name, so running it fails as "not installed"', async () => {
    expect(await nixLocator(kernelWith(() => []).kernel)()).toBe('nix');
  });
});
