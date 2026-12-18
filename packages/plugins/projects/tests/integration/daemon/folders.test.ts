import { describe, expect, test } from 'bun:test';
import type { KernelPorts, RootHandle, SpawnResult } from '@ferretry/kernel/contract';
import { kernelFolders } from '../../../daemon/adapters/folders.ts';

type Call = { program: string; args: readonly string[]; env?: unknown };

function machine(answer: (call: Call) => Partial<SpawnResult> | 'throw', directories: readonly string[] = []) {
  const calls: Call[] = [];
  const kernel = {
    spawn: {
      start: (program: string, args: readonly string[], options?: { env?: unknown }) => {
        const call = { program, args, env: options?.env };
        calls.push(call);
        const out = answer(call);
        if (out === 'throw') throw new Error('Executable not found in $PATH');
        const encoder = new TextEncoder();
        const empty = () => new ReadableStream<Uint8Array>({ start: stream => stream.close() });
        return {
          pid: 1,
          stdout: empty(),
          stderr: new ReadableStream<Uint8Array>({
            start: stream => {
              if (out.stderr !== undefined) stream.enqueue(encoder.encode(out.stderr));
              stream.close();
            },
          }),
          write: () => undefined,
          kill: () => undefined,
          exited: Promise.resolve(out.exitCode ?? 0),
          pipes: [],
          closePipes: () => undefined,
        };
      },
      run: async (program: string, args: readonly string[], options?: { env?: unknown }) => {
        const call = { program, args, env: options?.env };
        calls.push(call);
        const out = answer(call);
        if (out === 'throw') throw new Error('Executable not found in $PATH');
        return { exitCode: 0, signal: null, stdout: '', stderr: '', ...out } as SpawnResult;
      },
    },
    // `start` streams a child's stderr (git's progress); the same scripted answer, its `stderr` as the stream.
    // (the `start` below is only reached by `gitClone`)
    roots: {
      root: (_name: string, scope?: { subfolder?: string }) =>
        ({
          resolve: (relative: string) => ({ ok: true, value: `${scope?.subfolder ?? ''}${relative}` }),
          stat: async (path: string) => (directories.includes(path) ? { kind: 'directory' } : undefined),
        }) as unknown as RootHandle,
    },
    clock: { after: () => () => undefined },
  } as unknown as Pick<KernelPorts, 'roots' | 'spawn' | 'paths' | 'clock'>;
  return { folders: kernelFolders(kernel), calls };
}

describe('kernelFolders', () => {
  test('a directory is one the imports root can stat as a directory; anything else is not', async () => {
    const { folders } = machine(() => ({}), ['/work/there']);
    expect(await folders.isDirectory('/work/there')).toBe(true);
    expect(await folders.isDirectory('/work/absent')).toBe(false);
  });

  test('a folder that is a work tree is resolved through git, including the prefix of a subfolder', async () => {
    const { folders } = machine(call =>
      call.args.includes('--show-toplevel') ? { stdout: '/real/repo\nsub/dir/\n' } : {},
    );
    expect(await folders.canonical('/link/repo/sub/dir')).toBe('/real/repo/sub/dir');
  });

  test('a folder that git does not know is taken as given; so is a host without git', async () => {
    expect(await machine(() => ({ exitCode: 128 })).folders.canonical('/work/plain')).toBe('/work/plain');
    expect(await machine(() => 'throw').folders.canonical('/work/plain')).toBe('/work/plain');
  });

  test('the common directory is git’s absolute answer, else the relative one resolved against the root', async () => {
    const absolute = machine(() => ({ stdout: '/work/repo/.git\n' }));
    expect(await absolute.folders.gitCommonDirectory('/work/repo')).toBe('/work/repo/.git');
    const older = machine(call =>
      call.args.includes('--path-format=absolute') ? { exitCode: 129 } : { stdout: '.git\n' },
    );
    expect(await older.folders.gitCommonDirectory('/work/repo')).toBe('/work/repo/.git');
    expect(await machine(() => ({ exitCode: 128 })).folders.gitCommonDirectory('/work/plain')).toBeUndefined();
    expect(await machine(() => 'throw').folders.gitCommonDirectory('/work/plain')).toBeUndefined();
  });

  test('a clone hands git only the transports the address schema allows, and a failure says which git step', async () => {
    const ok = machine(() => ({}));
    await ok.folders.gitClone('https://host/r.git', '/work/r');
    expect(ok.calls[0]).toEqual({
      program: 'git',
      args: ['clone', '--progress', '--', 'https://host/r.git', '/work/r'],
      env: { GIT_ALLOW_PROTOCOL: 'https:ssh:file' },
    });
    await expect(machine(() => ({ exitCode: 1 })).folders.gitClone('https://h/r', '/w/r')).rejects.toThrow(
      'git clone failed',
    );
    await expect(machine(() => 'throw').folders.gitInit('/w/n')).rejects.toThrow('git init failed');
  });

  test('a clone tells git’s progress as it prints it, and a failure says git’s own sentence with the address left out', async () => {
    const heard: unknown[] = [];
    const progress = machine(() => ({
      stderr:
        "Cloning into 'r'...\rReceiving objects:  45% (45/100)\rReceiving objects: 100% (100/100), done.\nResolving deltas: 100% (5/5), done.\n",
    }));
    await progress.folders.gitClone('https://host/r.git', '/work/r', report => heard.push(report));
    expect(heard).toEqual([
      { phase: 'connecting', message: 'Connecting' },
      { phase: 'receiving', percent: 45, message: 'Receiving objects' },
      { phase: 'receiving', percent: 100, message: 'Receiving objects' },
      { phase: 'resolving', percent: 100, message: 'Resolving deltas' },
    ]);
    const address = 'https://me:ghp_TOKEN@host/o/r.git';
    const refused = machine(() => ({ exitCode: 128, stderr: `fatal: repository '${address}/' not found\n` }));
    const failure = (await refused.folders.gitClone(address, '/work/r').then(
      () => new Error('no failure'),
      (error: unknown) => error,
    )) as Error;
    expect(failure.message).toContain('not found');
    expect(failure.message).not.toContain('ghp_TOKEN');
    await expect(machine(() => 'throw').folders.gitClone('https://h/r', '/w/r')).rejects.toThrow(
      'git could not be started',
    );
  });

  test('a new folder is made owner-only without creating parents, and a refusal is one plain sentence', async () => {
    const ok = machine(() => ({}));
    await ok.folders.makeDirectory('/work/new');
    expect(ok.calls[0]).toMatchObject({ program: 'mkdir', args: ['-m', '700', '--', '/work/new'] });
    await expect(machine(() => ({ exitCode: 1 })).folders.makeDirectory('/work/new')).rejects.toThrow(
      'project folder could not be created',
    );
  });
});

describe('kernelFolders and git worktree repair', () => {
  const LISTED = [
    'worktree /work/app',
    'HEAD 3c10',
    '',
    'worktree /work/app-wt1',
    'HEAD 3c10',
    '',
    'worktree /work/app-wt2',
    'HEAD 3c10',
    '',
    'worktree /work/app-wt3',
    'HEAD 3c10',
    'prunable gitdir file points to non-existent location',
    '',
  ].join('\n');
  const is = (call: Call, verb: string) => call.args.includes(verb);

  test('repairs the linked worktrees git lists, with the hardened git, and counts the ones fixed and the ones left', async () => {
    const { folders, calls } = machine(call =>
      is(call, 'list')
        ? { stdout: LISTED }
        : {
            exitCode: 1,
            stderr: 'repair: .git file broken: /work/app-wt1\nerror: not a valid path: /work/app-wt2\n',
          },
    );
    // wt1 fixed; wt2 git could not fix; wt3's folder is gone: one repaired, two left.
    expect(await folders.repairWorktrees('/work/app')).toEqual({ repaired: 1, left: 2 });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.args).toEqual(expect.arrayContaining(['-C', '/work/app', 'worktree', 'list', '--porcelain']));
    // Only the folders that are there are handed to `repair`, after the verb: never the main checkout, never a gone one.
    const repair = calls[1]?.args ?? [];
    expect(repair.slice(repair.indexOf('repair'))).toEqual(['repair', '/work/app-wt1', '/work/app-wt2']);
    expect(calls[1]?.args).toContain('-C');
  });

  test('a repository whose linked worktrees are all gone has nothing to repair and says how many it left', async () => {
    const gone = ['worktree /work/app', '', 'worktree /work/app-wt3', 'prunable gone', ''].join('\n');
    const { folders, calls } = machine(() => ({ stdout: gone }));
    expect(await folders.repairWorktrees('/work/app')).toEqual({ repaired: 0, left: 1 });
    expect(calls).toHaveLength(1);
  });

  test('a repository with no linked worktree, a folder git does not know and a host without git repair nothing', async () => {
    expect(await machine(() => ({ stdout: 'worktree /work/app\n' })).folders.repairWorktrees('/work/app')).toEqual({
      repaired: 0,
      left: 0,
    });
    expect(await machine(() => ({ exitCode: 128 })).folders.repairWorktrees('/work/plain')).toEqual({
      repaired: 0,
      left: 0,
    });
    expect(await machine(() => 'throw').folders.repairWorktrees('/work/plain')).toEqual({ repaired: 0, left: 0 });
  });

  test('a git that cannot be started for the repair itself leaves every linked worktree', async () => {
    const { folders } = machine(call => (is(call, 'list') ? { stdout: LISTED } : 'throw'));
    expect(await folders.repairWorktrees('/work/app')).toEqual({ repaired: 0, left: 3 });
  });
});

describe('kernelFolders and the imports root', () => {
  const rooted = (handle: Partial<RootHandle>) =>
    kernelFolders({
      spawn: {
        run: async () => {
          throw new Error('Executable not found in $PATH');
        },
      },
      roots: { root: () => handle as RootHandle },
    } as unknown as Pick<KernelPorts, 'roots' | 'spawn' | 'paths'>);

  test('a folder the root will not name is neither a directory nor a name the owner may give', async () => {
    const folders = rooted({ resolve: () => ({ ok: false, reason: 'outside' }) as never });
    expect(await folders.isDirectory('/etc')).toBe(false);
    expect(await folders.mayName('/etc')).toBe(false);
  });

  test('a folder the root names is a name the owner may give', async () => {
    const folders = rooted({ resolve: () => ({ ok: true, value: '/work/alpha' }) as never });
    expect(await folders.mayName('/work/alpha')).toBe(true);
  });

  test('a stat that fails is not a directory', async () => {
    const folders = rooted({
      resolve: () => ({ ok: true, value: '/work/alpha' }) as never,
      stat: async () => {
        throw new Error('EACCES');
      },
    });
    expect(await folders.isDirectory('/work/alpha')).toBe(false);
  });

  test('a host that cannot start mkdir at all says the same one sentence as a refusal', async () => {
    const folders = rooted({});
    await expect(folders.makeDirectory('/work/new')).rejects.toThrow('project folder could not be created');
  });
});
