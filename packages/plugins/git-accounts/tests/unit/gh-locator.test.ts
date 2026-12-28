import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { ghLocator, ghSight } from '../../daemon/lib/gh-locator.ts';
import { testClient } from './run-folder.ts';
import { userInfo } from 'node:os';

const HOME = '/h/.fy';

/** Ports over a made-up machine: `found` maps a directory list to nothing, the first folder holding a `gh` wins. */
function locator(
  path: string | undefined,
  hasGh: readonly string[],
  fenced: (path: string) => string | undefined = () => undefined,
) {
  const asked: { directories: readonly string[] }[] = [];
  const checked: string[] = [];
  const run = ghLocator({
    home: () => '/home/synthetic',
    bindProgram: async program => testClient(program),
    daemonPath: () => path,
    which: async (name, options) => {
      asked.push(options);
      const dirs = [...options.directories, ...(path ?? '').split(':')];
      const folder = dirs.find(dir => hasGh.includes(dir));
      return folder === undefined ? undefined : `${folder}/${name}`;
    },
    stateHomeHolding: async candidate => {
      checked.push(candidate);
      return fenced(candidate);
    },
  });
  return { run, asked, checked };
}
const inHome = (path: string) => (path === HOME || path.startsWith(`${HOME}/`) ? HOME : undefined);

describe('which gh runs with a token', () => {
  test('S3: an arbitrary Nix-store client on daemon PATH is refused', async () => {
    const { run, asked } = locator('/nix/store/agent-selected/bin', ['/nix/store/agent-selected/bin']);
    await expect(run()).rejects.toThrow('not in a trusted installation');
    expect(asked[0]?.directories).not.toContain('/nix/store/agent-selected/bin');
  });

  test('S3: only fixed Nix profile roots may select store clients', async () => {
    for (const directory of [
      '/home/synthetic/.nix-profile/bin',
      `/etc/profiles/per-user/${userInfo().username}/bin`,
      '/run/current-system/sw/bin',
      '/nix/var/nix/profiles/default/bin',
    ]) {
      const run = ghLocator({
        home: () => '/home/synthetic',
        daemonPath: () => '/nix/store/agent-selected/bin',
        which: async (name, options) => (options.directories.includes(directory) ? `${directory}/${name}` : undefined),
        stateHomeHolding: async () => undefined,
        bindProgram: async named => testClient(`/nix/store/fixed-profile/bin/${named.split('/').at(-1)}`),
      });
      expect((await run()).program).toBe('/nix/store/fixed-profile/bin/gh');
    }
  });
  test('Ferretry’s own Nix folder counts for the daemon of the default home, and for no other', async () => {
    const own = '/home/synthetic/.local/share/ferretry/nix/now/bin';
    const at = (home: string | undefined) =>
      ghLocator({
        home: () => '/home/synthetic',
        daemonPath: () => '/usr/bin',
        which: async (name, options) => (options.directories.includes(own) ? `${own}/${name}` : undefined),
        stateHomeHolding: async path => (path === '/home/synthetic/.ferretry' ? home : undefined),
        bindProgram: async named => testClient(`/nix/store/setup/bin/${named.split('/').at(-1)}`),
      })();
    expect((await at('/home/synthetic/.ferretry')).program).toBe('/nix/store/setup/bin/gh');
    await expect(at(undefined)).rejects.toThrow('no gh program was found');
  });

  test('gh --jq takes a jq of the Nix store once the kernel has bound it, and refuses one it has not', async () => {
    const formatter = async (bound: boolean, program = '/nix/store/made-up-jq/bin/jq') => {
      const launch = await ghLocator({
        home: () => '/home/synthetic',
        daemonPath: () => '/usr/bin',
        which: async name => (name === 'gojq' ? undefined : `/home/synthetic/.nix-profile/bin/${name}`),
        stateHomeHolding: async () => undefined,
        bindProgram: async named =>
          named.endsWith('/jq')
            ? bound
              ? testClient(program)
              : undefined
            : testClient(`/nix/store/made-up/bin/${named.split('/').at(-1)}`),
      })();
      return await launch.formatter();
    };
    expect((await formatter(true)).program).toBe('/nix/store/made-up-jq/bin/jq');
    await expect(formatter(false)).rejects.toThrow('Leave --jq out');
    // A link in the profile that leads out of the store, and a file of another name in it.
    await expect(formatter(true, '/home/synthetic/bin/jq')).rejects.toThrow('Leave --jq out');
    await expect(formatter(true, '/nix/store/made-up-jq/bin/other')).rejects.toThrow('Leave --jq out');
  });

  test('the look names the folder of a gh that is there and not used; what it cannot tell it does not call missing', async () => {
    const look = (
      which: () => Promise<string | undefined>,
      held: (path: string) => string | undefined = () => undefined,
    ) =>
      ghSight({
        home: () => '/home/synthetic',
        daemonPath: () => '/snap/bin',
        which,
        stateHomeHolding: async path => held(path),
        bindProgram: async program => testClient(program),
      })();
    expect(await look(async () => '/usr/bin/gh')).toEqual({ here: true });
    expect(await look(async () => '/snap/bin/gh')).toEqual({ here: false, elsewhere: '/snap/bin' });
    expect(await look(async () => undefined)).toEqual({ here: false });
    // Ferretry's own shim, found by the daemon's PATH, is no gh of this computer.
    expect(await look(async () => `${HOME}/shims/gh`, inHome)).toEqual({ here: false });
    expect(await look(async () => Promise.reject(new Error('disk')))).toBeUndefined();
  });

  test('S3: a Nix profile must resolve into the Nix store', async () => {
    const run = ghLocator({
      home: () => '/home/synthetic',
      daemonPath: () => '/usr/bin',
      which: async name => `/home/synthetic/.nix-profile/bin/${name}`,
      stateHomeHolding: async () => undefined,
      bindProgram: async () => testClient('/usr/bin/gh'),
    });
    await expect(run()).rejects.toThrow('not in a trusted installation');
  });

  test('R2 portability: fixed package-prefix order ignores a planted earlier PATH client', async () => {
    const asked: string[][] = [];
    const bound: string[] = [];
    const run = ghLocator({
      home: () => '/home/synthetic',
      daemonPath: () => '/tmp/planted:/usr/local/bin:/opt/homebrew/bin',
      which: async (name, options) => {
        asked.push([...options.directories]);
        const found = options.directories.find(dir =>
          ['/tmp/planted', '/usr/local/bin', '/opt/homebrew/bin'].includes(dir),
        );
        return found === undefined ? undefined : `${found}/${name}`;
      },
      stateHomeHolding: async () => undefined,
      bindProgram: async program => {
        bound.push(program);
        return testClient(program);
      },
    });
    expect((await run()).program).toBe('/opt/homebrew/bin/gh');
    expect(bound).toEqual(['/opt/homebrew/bin/gh', '/opt/homebrew/bin/git']);
    expect(asked[0]).not.toContain('/tmp/planted');
  });
  // The one case that needs a real process (a bound `gh` really starting its git) is tests/integration/daemon/gh-locator-real.test.ts.

  test('R2 portability: a fixed prefix resolving into an arbitrary project is refused', async () => {
    const run = ghLocator({
      home: () => '/home/synthetic',
      daemonPath: () => '/tmp/planted',
      which: async name => `/opt/homebrew/bin/${name}`,
      stateHomeHolding: async () => undefined,
      bindProgram: async () => testClient('/synthetic-project/gh'),
    });
    await expect(run()).rejects.toThrow('not in a trusted installation');
  });

  test('the first gh outside the state home, as an absolute path; state-home, relative, empty and repeated entries are never offered', async () => {
    const { run, asked } = locator(
      `${HOME}/shims:rel/bin::/opt/bin:/opt/bin:/usr/bin`,
      [`${HOME}/shims`, '/usr/bin'],
      inHome,
    );
    // Raw daemon folders are never offered; only fixed install locations enter discovery.
    expect(await run()).toMatchObject({ program: '/usr/bin/gh', path: '/usr/bin:/bin' });
    expect(asked[0]?.directories.slice(0, 3)).toEqual([
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/home/linuxbrew/.linuxbrew/bin',
    ]);
    expect(asked[0]?.directories).not.toContain('/opt/bin');
  });

  test('only the canonical bound package directories enter the child PATH', async () => {
    const run = ghLocator({
      home: () => '/home/synthetic',
      bindProgram: async program =>
        testClient(
          `/opt/homebrew/Cellar/${program.endsWith('/gh') ? 'gh' : 'git'}/1/bin/${program.endsWith('/gh') ? 'gh' : 'git'}`,
        ),
      daemonPath: () => `${HOME}/shims`,
      which: async name => `/opt/homebrew/bin/${name}`,
      stateHomeHolding: async candidate => inHome(candidate),
    });
    expect(await run()).toMatchObject({
      program: '/opt/homebrew/Cellar/gh/1/bin/gh',
      path: '/opt/homebrew/Cellar/git/1/bin:/opt/homebrew/Cellar/gh/1/bin:/usr/bin:/bin',
    });
  });

  test('a PATH the daemon does not have still searches (the kernel falls back to its own list)', async () => {
    const { run, asked } = locator(undefined, []);
    await expect(run()).rejects.toMatchObject({ status: 403, code: 'invalid_request' });
    expect(asked[0]?.directories).toContain('/usr/bin');
  });

  test('no gh anywhere refuses in a sentence', async () => {
    await expect(locator('/usr/bin', []).run()).rejects.toThrow('no gh program was found outside');
  });

  test('a gh the kernel found inside the state home (by the fallback to the whole PATH) is refused', async () => {
    const { run, checked } = locator(`${HOME}/shims:/usr/bin`, [`${HOME}/shims`], inHome);
    await expect(run()).rejects.toThrow("inside Ferretry's own folders");
    expect(checked.at(-1)).toBe(`${HOME}/shims/gh`);
  });

  test('a fence that cannot be built is a refusal, not a guess, and the error is always an ApiError', async () => {
    const run = ghLocator({
      home: () => '/home/synthetic',
      bindProgram: async program => testClient(program),
      daemonPath: () => '/usr/bin',
      which: async () => '/usr/bin/gh',
      stateHomeHolding: async () => {
        throw new Error('fence');
      },
    });
    const error = await run().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toContain('could not check where the gh program is');
  });
});
