import { describe, expect, test } from 'bun:test';
import type { RootsPort } from '@ferretry/kernel/contract';
import { DOCKER_SIGN_IN_WORDS } from '../../../contract/docker-sign-in.ts';
import {
  dockerProgramView,
  locateDocker,
  locateProgram,
  programPorts,
} from '../../../daemon/features/registry-run/adapters/program.ts';
import { readArchive } from '../../../daemon/features/registry-run/adapters/archive.ts';
describe('proven npm program lookup', () => {
  const ports = (found: string | undefined, state = false) => ({
    daemonPath: () => '/usr/bin:/state/shims:relative',
    which: async () => found,
    stateHomeHolding: async (p: string) => (state && p.startsWith('/state') ? '/state' : undefined),
    bindProgram: async (p: string, options: unknown) => {
      expect(options).toEqual({ npmScript: true });
      return {
        program: `${p.slice(0, p.lastIndexOf('/'))}/node`,
        args: ['/usr/lib/node_modules/npm/bin/npm-cli.js'],
        verify: async () => true,
      };
    },
  });
  test('removes state-home directories and binds the canonical executable identity', async () => {
    const p = await locateProgram('npm', ports('/usr/bin/npm', true) as never);
    expect(p?.searchPath).toBe('/usr/bin');
    expect(await p?.verify()).toBe(true);
    expect((await locateProgram('npm', ports('/opt/bin/npm') as never))?.searchPath).toBe(
      '/opt/bin:/usr/bin:/state/shims',
    );
  });
  test('refuses missing, relative, unbound and state-home programs and lookup errors', async () => {
    for (const port of [
      ports(undefined),
      ports('relative'),
      ports('/state/shims/npm', true),
      { ...ports('/usr/bin/npm'), bindProgram: async () => undefined },
      { ...ports('/usr/bin/npm'), bindProgram: async () => ({ program: '/usr/bin/npm', verify: async () => true }) },
      {
        ...ports('/usr/bin/npm'),
        bindProgram: async () => ({ program: '/usr/bin/node', args: [], verify: async () => true }),
      },
      {
        ...ports('/usr/bin/npm'),
        stateHomeHolding: async () => {
          throw new Error('bad');
        },
      },
    ])
      expect(await locateProgram('npm', port as never)).toBeUndefined();
    expect(
      (await locateProgram('npm', { ...ports('/opt/npm'), daemonPath: () => undefined } as never))?.searchPath,
    ).toBe('/opt');
  });
  test('carries the bound Node/npm pair, refusing an entry point inside the state home', async () => {
    const make = (entry: string) => ({
      ...ports('/usr/bin/npm', true),
      bindProgram: async () => ({ program: '/usr/bin/node', args: [entry], verify: async () => true }),
    });
    const program = await locateProgram('npm', make('/usr/lib/node_modules/npm/bin/npm-cli.js') as never);
    expect(program?.path).toBe('/usr/bin/node');
    expect(program?.args).toEqual(['/usr/lib/node_modules/npm/bin/npm-cli.js']);
    expect(await locateProgram('npm', make('/state/npm-cli.js') as never)).toBeUndefined();
    expect(await locateProgram('npm', make('relative') as never)).toBeUndefined();
  });
});

describe('native docker program lookup', () => {
  const native = (found: string | undefined, over: Record<string, unknown> = {}, state = false) => ({
    daemonPath: () => '/usr/bin:/state/shims',
    which: async () => found,
    stateHomeHolding: async (p: string) => (state && p.startsWith('/state') ? '/state' : undefined),
    bindProgram: async (p: string, options: unknown) => {
      expect(options).toBeUndefined();
      return { program: p, verify: async () => true };
    },
    ...over,
  });
  test('binds the native executable by identity, with no search path and no arguments', async () => {
    const p = await locateProgram('docker', native('/usr/bin/docker') as never);
    expect(p).toMatchObject({ path: '/usr/bin/docker', args: [], searchPath: '' });
    expect(await p?.verify()).toBe(true);
  });
  test('keeps the arguments the binding carries', async () => {
    const p = await locateProgram(
      'docker',
      native('/usr/bin/docker', {
        bindProgram: async (path: string) => ({ program: path, args: ['--x'], verify: async () => true }),
      }) as never,
    );
    expect(p?.args).toEqual(['--x']);
  });
  test('refuses an unbound program and one whose canonical file is in the state home', async () => {
    expect(
      await locateProgram('docker', native('/usr/bin/docker', { bindProgram: async () => undefined }) as never),
    ).toBeUndefined();
    expect(
      await locateProgram(
        'docker',
        native(
          '/usr/bin/docker',
          {
            bindProgram: async () => ({ program: '/state/real/docker', verify: async () => true }),
          },
          true,
        ) as never,
      ),
    ).toBeUndefined();
  });
});

describe('the plain docker client behind the Nix wrapper (location only: never read, guessed or run)', () => {
  const HASH = 'a'.repeat(32);
  const PKG = `/nix/store/${HASH}-docker-29.9.1`;
  const WRAPPER = `${PKG}/bin/docker`;
  const CLIENT = `${PKG}/libexec/docker/docker`;
  /** A world where `docker` resolves to `found`, the canonical file of that is `real`, and each client path binds as the table says. */
  const world = (
    found: string,
    real: string,
    clients: Record<string, 'ok' | 'missing' | 'untrusted' | { link: string }> = {},
  ) => {
    const bound: string[] = [];
    const ports = {
      daemonPath: () => '/home/u/.nix-profile/bin:/usr/bin',
      which: async () => found,
      stateHomeHolding: async (p: string) => (p.startsWith('/state') ? '/state' : undefined),
      bindProgram: async (path: string, options?: { requireProof?: true }) => {
        bound.push(path);
        if (path === found) return { program: real, verify: async () => true };
        const how = clients[path];
        if (how === undefined || how === 'missing') {
          if (options?.requireProof === true) return undefined;
          return undefined;
        }
        if (how === 'untrusted') {
          if (options?.requireProof === true) throw new Error(`Cannot prove the installed program: ${path}`);
          return undefined;
        }
        if (how === 'ok') return { program: path, verify: async () => true };
        return { program: how.link, verify: async () => true };
      },
    };
    return { ports, bound };
  };
  const used = async (w: ReturnType<typeof world>) => await locateDocker(w.ports as never);

  test('the same package folder: the plain client is bound and started, the wrapper is not', async () => {
    const w = world(WRAPPER, WRAPPER, { [CLIENT]: 'ok' });
    expect(await used(w)).toMatchObject({ path: CLIENT, args: [], searchPath: '' });
    expect(w.bound).toEqual([WRAPPER, CLIENT]);
  });
  test('found through a link (the profile) that resolves to exactly the package wrapper: the same', async () => {
    const w = world('/home/u/.nix-profile/bin/docker', WRAPPER, { [CLIENT]: 'ok' });
    expect(await used(w)).toMatchObject({ path: CLIENT });
  });
  test('the plain client verifies as itself (the identity bound), not as the wrapper', async () => {
    const w = world(WRAPPER, WRAPPER, { [CLIENT]: 'ok' });
    const program = await used(w);
    if (program === undefined || 'refusal' in program) throw new Error('not found');
    expect(await program.verify()).toBe(true);
  });
  test('another package folder holds the client: today’s lookup stands (the wrapper), and that folder is never asked', async () => {
    const other = `/nix/store/${'b'.repeat(32)}-docker-29.9.1/libexec/docker/docker`;
    const w = world(WRAPPER, WRAPPER, { [other]: 'ok' });
    expect(await used(w)).toMatchObject({ path: WRAPPER });
    expect(w.bound).toEqual([WRAPPER, CLIENT]);
  });
  test('a link in place of the client (it resolves elsewhere): not the plain client, today’s lookup stands', async () => {
    const w = world(WRAPPER, WRAPPER, { [CLIENT]: { link: '/nix/store/' + 'c'.repeat(32) + '-x/bin/docker' } });
    expect(await used(w)).toMatchObject({ path: WRAPPER });
  });
  test('a missing client: today’s lookup stands (the wrapper, which the channel then refuses with plain words)', async () => {
    const w = world(WRAPPER, WRAPPER, { [CLIENT]: 'missing' });
    expect(await used(w)).toMatchObject({ path: WRAPPER });
  });
  test('a client that cannot be bound (a user-owned single-user store): refused, no fallback to the wrapper, and the words name the package', async () => {
    const w = world(WRAPPER, WRAPPER, { [CLIENT]: 'untrusted' });
    const answer = await used(w);
    expect(answer).toHaveProperty('refusal');
    const words = (answer as { refusal: string }).refusal;
    expect(words).toContain(CLIENT);
    expect(words).toContain('docker.io');
    expect(words).toContain('first on Ferretry’s path');
    expect(words).toContain('no fallback'.replace('no fallback', 'does not fall back'));
  });
  test('a client in the state home is refused, never started', async () => {
    const w = world(WRAPPER, WRAPPER, { [CLIENT]: { link: '/state/docker' } });
    expect(await used(w)).toMatchObject({ path: WRAPPER });
  });
  test.each([
    ['a look-alike outside /nix/store', `/opt/nix/store/${HASH}-docker-29.9.1/bin/docker`],
    ['a store path that is not one package folder (two levels)', `/nix/store/${HASH}-docker/extra/bin/docker`],
    ['a folder that is not a store hash', '/nix/store/docker-29.9.1/bin/docker'],
    ['a different program name', `${PKG}/bin/dockerd`],
    ['/usr/bin/docker', '/usr/bin/docker'],
  ])('%s: today’s lookup, the client path is never asked', async (_name, real) => {
    const w = world(real, real, { [`${real.slice(0, real.lastIndexOf('/bin/'))}/libexec/docker/docker`]: 'ok' });
    expect(await used(w)).toMatchObject({ path: real });
    expect(w.bound).toEqual([real]);
  });
  test('a lookup that throws (the kernel cannot be asked) finds no docker: nothing runs, nothing is guessed', async () => {
    const broken = {
      ...world(WRAPPER, WRAPPER).ports,
      which: async () => {
        throw new Error('the kernel could not be asked');
      },
    };
    expect(await locateDocker(broken as never)).toBeUndefined();
    expect(await dockerProgramView(broken as never)).toEqual({ found: false, why: DOCKER_SIGN_IN_WORDS.noDocker });
  });
  test('the screen is told which docker would run, the plain client behind the wrapper, found without starting anything', async () => {
    const w = world(WRAPPER, WRAPPER, { [CLIENT]: 'ok' });
    expect(await dockerProgramView(w.ports as never)).toEqual({ found: true, path: CLIENT });
  });
  test('the screen is told why no docker would run: none found, or the plain client refused (with the sentence of the refusal)', async () => {
    const none = { ...world(WRAPPER, WRAPPER).ports, which: async () => undefined };
    expect(await dockerProgramView(none as never)).toEqual({ found: false, why: DOCKER_SIGN_IN_WORDS.noDocker });
    const refused = world(WRAPPER, WRAPPER, { [CLIENT]: 'untrusted' });
    const view = await dockerProgramView(refused.ports as never);
    expect(view.found).toBe(false);
    expect(view.found ? '' : view.why).toContain(CLIENT);
  });
  test('the kernel’s paths and the daemon’s own search path become the lookup’s ports, each call passed straight through', async () => {
    const calls: unknown[][] = [];
    const ports = programPorts({
      paths: {
        which: async (...args: unknown[]) => {
          calls.push(['which', ...args]);
          return '/usr/bin/docker';
        },
        stateHomeHolding: async (...args: unknown[]) => {
          calls.push(['holding', ...args]);
          return undefined;
        },
        bindProgram: async (...args: unknown[]) => {
          calls.push(['bind', ...args]);
          return undefined;
        },
      },
      hostFacts: { launchGuard: () => ({ searchPath: '/usr/bin:/opt/bin' }) },
    } as never);
    expect(ports.daemonPath()).toBe('/usr/bin:/opt/bin');
    expect(await ports.which('docker', { directories: ['/usr/bin'] })).toBe('/usr/bin/docker');
    expect(await ports.stateHomeHolding('/usr/bin/docker')).toBeUndefined();
    expect(await ports.bindProgram('/usr/bin/docker', { requireProof: true })).toBeUndefined();
    expect(calls).toEqual([
      ['which', 'docker', { directories: ['/usr/bin'] }],
      ['holding', '/usr/bin/docker'],
      ['bind', '/usr/bin/docker', { requireProof: true }],
    ]);
  });
  test('locateProgram("docker") keeps answering a program or nothing, never a refusal', async () => {
    const w = world(WRAPPER, WRAPPER, { [CLIENT]: 'untrusted' });
    expect(await locateProgram('docker', w.ports as never)).toBeUndefined();
  });
});

describe('fenced prepared-archive snapshot', () => {
  function roots(
    options: {
      refuse?: boolean;
      kind?: string;
      size?: number;
      links?: number;
      bytes?: Uint8Array;
      throws?: boolean;
    } = {},
  ) {
    let reads = 0;
    const port = {
      root: (name: string, scope: { subfolder: string }) => {
        expect(name).toBe('imports');
        expect(scope.subfolder).toBe('/work');
        return {
          resolve: (relative: string) => {
            expect(relative).toBe('p.tgz');
            return options.refuse ? { ok: false } : { ok: true, value: relative };
          },
          lstat: async () => ({ kind: options.kind ?? 'file', links: options.links ?? 1, size: options.size ?? 2 }),
          readBytes: async (_p: unknown, cap: number) => {
            reads++;
            expect(cap).toBe(64 * 1024 * 1024);
            if (options.throws) throw new Error('file changed');
            return options.bytes ?? new Uint8Array([0x1f, 0x8b]);
          },
        };
      },
    } as unknown as RootsPort;
    return { port, reads: () => reads };
  }
  test('reads only a bounded regular gzip snapshot through the kernel root, before a credential is involved', async () => {
    const w = roots();
    expect(await readArchive(w.port, '/work/p.tgz')).toEqual(new Uint8Array([0x1f, 0x8b]));
    expect(w.reads()).toBe(1);
  });
  test('refuses fences, directories, symlinks, hard links, oversized files, non-gzip bytes and changing files', async () => {
    for (const options of [
      { refuse: true },
      { kind: 'directory' },
      { kind: 'symlink' },
      { links: 2 },
      { size: 64 * 1024 * 1024 + 1 },
      { bytes: new Uint8Array([0, 0x8b]) },
      { bytes: new Uint8Array([0x1f, 0]) },
      { throws: true },
    ]) {
      const w = roots(options);
      expect(await readArchive(w.port, '/work/p.tgz')).toBeUndefined();
    }
  });
});
