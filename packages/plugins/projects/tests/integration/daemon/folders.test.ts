import { describe, expect, test } from 'bun:test';
import type { KernelPorts, RootHandle, SpawnResult } from '@ferretry/kernel/contract';
import { kernelFolders } from '../../../daemon/adapters/folders.ts';

type Call = { program: string; args: readonly string[]; env?: unknown };

function machine(
  answer: (call: Call) => Partial<SpawnResult> | 'throw',
  directories: readonly string[] = [],
  files: Readonly<Record<string, string>> = {},
) {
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
          resolve: (relative: string) => ({
            ok: true,
            value: `${scope?.subfolder ?? ''}${relative === '' ? '' : '/' + relative}`,
          }),
          stat: async (path: string) => (directories.includes(path) ? { kind: 'directory' } : undefined),
          readText: async (path: string) => {
            const text = files[path];
            if (text === undefined) throw new Error('ENOENT');
            return text;
          },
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

describe('kernelFolders reports linked worktrees without automatic repair', () => {
  test('remote and checkout identity reads use Git and refuse unreadable or unrelated checkouts', async () => {
    expect(
      await machine(() => ({
        stdout: 'remote.backup.url https://host/o/backup\nremote.origin.url https://host/o/app\nnoise\n',
      })).folders.gitRemote('/work/app'),
    ).toBe('https://host/o/app');
    expect(
      await machine(() => ({ stdout: 'remote.backup.url https://host/o/backup\n' })).folders.gitRemote('/work/app'),
    ).toBe('https://host/o/backup');
    expect(await machine(() => ({ stdout: '' })).folders.gitRemote('/work/app')).toBeUndefined();
    expect(await machine(() => ({ exitCode: 128 })).folders.gitRemote('/work/app')).toBeUndefined();
    expect(await machine(() => 'throw').folders.gitRemote('/work/app')).toBeUndefined();
    expect(
      await machine(() => ({ stdout: 'false\n/work/app\n/work/app/.git\n' })).folders.isCheckout(
        '/work/app',
        '/work/app/.git',
      ),
    ).toBe(true);
    for (const stdout of [
      'true\n/work/app\n/work/app/.git\n',
      'false\n/other\n/work/app/.git\n',
      'false\n/work/app\n/other/.git\n',
    ])
      expect(await machine(() => ({ stdout })).folders.isCheckout('/work/app', '/work/app/.git')).toBe(false);
    expect(await machine(() => ({ exitCode: 128 })).folders.isCheckout('/work/app', '/work/app/.git')).toBe(false);
    expect(await machine(() => 'throw').folders.isCheckout('/work/app', '/work/app/.git')).toBe(false);
  });
  const LISTED = 'worktree /work/app\n\nworktree /work/linked\n\nworktree /work/gone\nprunable gone\n';
  test('withholds every command when any inventory path cannot be verified, and runs no repair', async () => {
    const { folders, calls } = machine(call =>
      call.args.includes('list')
        ? { stdout: LISTED }
        : call.args.includes('/work/app')
          ? { stdout: '/work/app/.git\n' }
          : { exitCode: 128 },
    );
    const report = await folders.repairWorktrees('/work/app');
    expect(report).toMatchObject({
      repaired: 0,
      left: 3,
      reports: [
        { path: '/work/app', reason: expect.stringContaining('another inventory entry is uncertain') },
        { path: '/work/linked', reason: expect.stringContaining('Cannot verify') },
        { path: '/work/gone', reason: expect.stringContaining('Cannot verify') },
      ],
    });
    expect(report.reports?.every(entry => !('command' in entry))).toBe(true);
    expect(calls.some(call => call.args.includes('repair'))).toBe(false);
  });
  test('commands are offered for broken links only after every inventory entry proves ownership', async () => {
    const { folders } = machine(
      call =>
        call.args.includes('list')
          ? { stdout: LISTED }
          : call.args.includes('/work/app')
            ? { stdout: '/work/app/.git\n' }
            : { exitCode: 128 },
      [],
      {
        '/work/linked/.git': 'gitdir: /work/app/.git/worktrees/linked\n',
        '/work/gone/.git': 'gitdir: /work/app/.git/worktrees/gone\n',
      },
    );
    expect(await folders.repairWorktrees('/work/app')).toEqual({
      repaired: 0,
      left: 2,
      reports: [
        { path: '/work/linked', command: "git --git-dir '/work/app/.git' worktree repair '/work/linked'" },
        { path: '/work/gone', command: "git --git-dir '/work/app/.git' worktree repair '/work/gone'" },
      ],
    });
  });
  test('a mismatched main inventory entry suppresses the command for a verified moved linked checkout', async () => {
    const { folders } = machine(call =>
      call.args.includes('list')
        ? { stdout: 'worktree /work/main\n\nworktree /work/old-linked\n' }
        : { stdout: call.args.includes('/work/main') ? '/other/.git\n' : '/work/repo/.git\n' },
    );
    const report = await folders.repairWorktrees('/work/new-linked', {
      from: '/work/old-linked',
      to: '/work/new-linked',
    });
    expect(report).toMatchObject({
      repaired: 0,
      left: 2,
      reports: [
        { path: '/work/main', reason: expect.stringContaining('belongs to another repository') },
        { path: '/work/new-linked', reason: expect.stringContaining('another inventory entry is uncertain') },
      ],
    });
    expect(report.reports?.every(entry => !('command' in entry))).toBe(true);
  });
  test('invalid metadata does not prove ownership and an empty inventory cannot authorize repair', async () => {
    const { folders } = machine(
      call =>
        call.args.includes('list')
          ? { stdout: 'worktree /work/app\n\nworktree /work/linked\n' }
          : call.args.includes('/work/app')
            ? { stdout: '/work/app/.git\n' }
            : { exitCode: 128 },
      [],
      {
        '/work/linked/.git': 'not a Git file',
      },
    );
    expect((await folders.repairWorktrees('/work/app')).reports).toMatchObject([
      { path: '/work/app', reason: expect.any(String) },
      { path: '/work/linked', reason: expect.stringContaining('Cannot verify') },
    ]);
    expect(
      await machine(call => ({ stdout: call.args.includes('list') ? '' : '/work/app/.git\n' })).folders.repairWorktrees(
        '/work/app',
      ),
    ).toMatchObject({
      reports: [{ path: '/work/app', reason: expect.stringContaining('Cannot verify the worktree inventory') }],
    });
  });
  test('a healthy link needs no report', async () => {
    const { folders } = machine(call => ({
      stdout: call.args.includes('list') ? 'worktree /work/app\n\nworktree /work/linked\n' : '/work/app/.git\n',
    }));
    expect(await folders.repairWorktrees('/work/app')).toEqual({ repaired: 0, left: 0 });
  });
  test('an unreadable inventory is reported; no linked worktrees or missing git changes nothing', async () => {
    expect(
      await machine(call => ({
        stdout: call.args.includes('list') ? 'worktree /work/app\n' : '/work/app/.git\n',
      })).folders.repairWorktrees('/work/app'),
    ).toEqual({ repaired: 0, left: 0 });
    expect(
      await machine(call =>
        call.args.includes('list') ? { exitCode: 128 } : { stdout: '/work/app/.git\n' },
      ).folders.repairWorktrees('/work/app'),
    ).toEqual({
      repaired: 0,
      left: 1,
      reports: [{ path: '/work/app', reason: 'Cannot verify the worktree inventory; no repair command offered.' }],
    });
    expect(await machine(() => 'throw').folders.repairWorktrees('/work/app')).toEqual({ repaired: 0, left: 0 });
  });
  test('root commits are sorted and deduplicated; absent or unreadable history stays unknown', async () => {
    const a = 'a'.repeat(40);
    const b = 'b'.repeat(40);
    expect(
      await machine(() => ({ stdout: b + '\n' + a + '\n' + b + '\n' })).folders.gitRootCommits('/work/app'),
    ).toEqual([a, b]);
    for (const output of ['', 'invalid'])
      expect(await machine(() => ({ stdout: output })).folders.gitRootCommits('/work/app')).toBeUndefined();
    expect(await machine(() => ({ exitCode: 128 })).folders.gitRootCommits('/work/app')).toBeUndefined();
    expect(await machine(() => 'throw').folders.gitRootCommits('/work/app')).toBeUndefined();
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
