import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { harnessFallbackDirectories, whichHarness } from '../../../contract/index.ts';

interface World {
  readonly onPath?: string;
  readonly fallback?: string;
  readonly home?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** A plugin that declares only `uname`: every `printenv` is refused. */
  readonly noPrintenv?: boolean;
  readonly uname?: string;
  readonly factsThrow?: boolean;
}

function world(options: World = {}) {
  const whichCalls: { name: string; directories: readonly string[] | undefined }[] = [];
  const spawned: string[] = [];
  const kernel = {
    paths: {
      home: () => options.home ?? '/home/me',
      which: async (name: string, asked?: { readonly directories?: readonly string[] }) => {
        whichCalls.push({ name, directories: asked?.directories });
        return asked?.directories === undefined ? options.onPath : options.fallback;
      },
    },
    spawn: {
      run: async (program: string, args: readonly string[]) => {
        spawned.push([program, ...args].join(' '));
        if (options.factsThrow === true || (options.noPrintenv === true && program === 'printenv'))
          throw new Error('refused');
        if (program === 'uname') return { exitCode: 0, signal: null, stdout: options.uname ?? 'Linux\n', stderr: '' };
        const value = options.env?.[args[0] ?? ''];
        return value === undefined
          ? { exitCode: 1, signal: null, stdout: '', stderr: '' }
          : { exitCode: 0, signal: null, stdout: `${value}\n`, stderr: '' };
      },
    },
  } as unknown as Pick<KernelPorts, 'paths' | 'spawn'>;
  return { kernel, whichCalls, spawned };
}

describe('whichHarness', () => {
  test('a program on the daemon PATH is the answer, and nothing else is asked', async () => {
    const w = world({ onPath: '/usr/bin/agy', fallback: '/home/me/.local/bin/agy' });
    expect(await whichHarness(w.kernel, 'agy')).toBe('/usr/bin/agy');
    expect(w.whichCalls).toEqual([{ name: 'agy', directories: undefined }]);
    expect(w.spawned).toEqual([]);
  });

  test("not on PATH: the folders an installer writes to are searched, in the one list's order", async () => {
    const w = world({ fallback: '/home/me/.local/bin/agy', uname: 'Linux\n' });
    expect(await whichHarness(w.kernel, 'agy')).toBe('/home/me/.local/bin/agy');
    expect(w.whichCalls).toEqual([
      { name: 'agy', directories: undefined },
      { name: 'agy', directories: harnessFallbackDirectories({ home: '/home/me', platform: 'linux' }) },
    ]);
    expect(w.whichCalls[1]?.directories?.[0]).toBe('/home/me/.local/bin');
  });

  test('on macOS Homebrew’s folder is searched, and the XDG state home is honoured', async () => {
    const w = world({ home: '/Users/me', env: { XDG_STATE_HOME: '/Users/me/state' }, uname: 'Darwin\n' });
    await whichHarness(w.kernel, 'kiro-cli');
    const searched = w.whichCalls[1]?.directories ?? [];
    expect(searched).toContain('/opt/homebrew/bin');
    expect(searched).toContain('/Users/me/state/nix/profile/bin');
  });

  test('home comes from the kernel: with no printenv permission ~/.local/bin is still searched, and HOME is never spawned', async () => {
    const w = world({ noPrintenv: true, fallback: '/home/me/.local/bin/agy' });
    expect(await whichHarness(w.kernel, 'agy')).toBe('/home/me/.local/bin/agy');
    expect(w.whichCalls[1]?.directories?.[0]).toBe('/home/me/.local/bin');
    expect(w.spawned).not.toContain('printenv HOME');
  });

  test('nowhere: undefined', async () => {
    expect(await whichHarness(world().kernel, 'agy')).toBeUndefined();
  });

  test('a machine fact that cannot be read never throws: the folders that need no home are still searched', async () => {
    const w = world({ factsThrow: true, home: '', fallback: '/usr/local/bin/agy' });
    expect(await whichHarness(w.kernel, 'agy')).toBe('/usr/local/bin/agy');
    expect(w.whichCalls[1]?.directories).toEqual(['/nix/var/nix/profiles/default/bin', '/usr/local/bin']);
  });
});

describe('harnessFallbackDirectories (the one list, now owned by Ferrets)', () => {
  test('a relative or empty home leaves the folders under it out', () => {
    expect(harnessFallbackDirectories({ home: 'relative', platform: 'linux' })).toEqual([
      '/nix/var/nix/profiles/default/bin',
      '/usr/local/bin',
    ]);
    expect(harnessFallbackDirectories({ home: '', platform: 'darwin' })).toEqual([
      '/nix/var/nix/profiles/default/bin',
      '/usr/local/bin',
      '/opt/homebrew/bin',
    ]);
  });
  test('each folder once, home folders first', () => {
    const list = harnessFallbackDirectories({ home: '/home/me/', platform: 'linux' });
    expect(new Set(list).size).toBe(list.length);
    expect(list.slice(0, 3)).toEqual(['/home/me/.local/bin', '/home/me/.npm-global/bin', '/home/me/.bun/bin']);
    expect(list).toContain('/nix/var/nix/profiles/default/bin');
  });
});
