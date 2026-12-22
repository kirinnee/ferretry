import { describe, expect, test } from 'bun:test';
import type { RootsPort } from '@ferretry/kernel/contract';
import { locateProgram } from '../../../daemon/features/registry-run/adapters/program.ts';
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
