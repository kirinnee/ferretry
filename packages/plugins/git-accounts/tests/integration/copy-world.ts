/**
 * A real folder, a real git and the kernel's real held roots, for the copy's folder work. Only the transport is a stand-in: the ssh
 * address is handed to a local bare repository, and every child's program, arguments and environment is recorded.
 */
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KernelPorts, SpawnPort } from '@ferretry/kernel/contract';
import type { FolderGate, FolderGateVerdict, FolderNamesView } from '@ferretry/plugin-projects/contract';
import { bunSpawn } from '../../../../core/kernel/host/adapters/process.ts';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { platformRootPinner } from '../../../../core/kernel/host/adapters/pinned/index.ts';
import { restrictSpawn } from '../../../../core/kernel/host/permissions.ts';
import { PinRegistry } from '../../../../core/kernel/host/pins.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { CopyDisk, type CopyRun } from '../../daemon/features/copy/disk.ts';

const ADDRESS = 'git@github.com:octo-fake/home-manager.git';

/** No settings of the machine the test runs on (a required git-lfs filter in the system config would make `git add` fail): none of the system's or the person's git config reaches a child. */
const NO_MACHINE_SETTINGS = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } as const;

export const execute = async (program: string, args: readonly string[], cwd?: string, env?: Record<string, string>) => {
  const child = Bun.spawn([program, ...args], {
    cwd,
    env: { ...process.env, ...NO_MACHINE_SETTINGS, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode, signal: null };
};
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];

/** Builds the world's repository: a step that does not end with 0 throws, so an empty world can never look like a finding. */
const build = async (program: string, args: readonly string[], cwd?: string): Promise<void> => {
  const done = await execute(program, args, cwd);
  if (done.exitCode !== 0)
    throw new Error(
      `the test world could not be built: ${program} ${args.join(' ')} ended with ${String(done.exitCode)}: ${done.stderr.trim()}`,
    );
};

interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>> | undefined;
}

export async function copyWorld(
  options: { readonly commit?: boolean; readonly files?: number; readonly lfs?: boolean } = {},
) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'fy-copy-')));
  const user = join(parent, 'user');
  const outside = join(parent, 'outside');
  const bare = join(outside, 'source.git');
  const work = join(outside, 'work');
  for (const path of [user, outside, work, join(parent, 'fy-home')]) await mkdir(path, { recursive: true });
  await build('git', ['init', '--bare', '-b', 'main', bare]);
  if (options.commit !== false) {
    await build('git', ['init', '-b', 'main', work]);
    await mkdir(join(work, 'sub'));
    await writeFile(join(work, 'a.txt'), 'from the repository');
    await writeFile(join(work, 'sub', 'b.txt'), 'b');
    // A repository that keeps big files with git-lfs: .gitattributes names the filter, and what is stored in git is the POINTER text.
    if (options.lfs === true) {
      await writeFile(join(work, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
      await writeFile(
        join(work, 'big.bin'),
        'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n',
      );
    }
    // A big repository: names long enough that git's status of the empty folder is several MiB of lines.
    for (let n = 0; n < (options.files ?? 0); n += 1) {
      const dir = join(work, 'big', String(Math.floor(n / 100)));
      if (n % 100 === 0) await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${'x'.repeat(60)}-${String(n)}.txt`), '');
    }
    await build('git', [...ID, 'add', '.'], work);
    await build('git', [...ID, 'commit', '-m', 'one'], work);
    await build('git', ['push', bare, 'main'], work);
  }
  const calls: Call[] = [];
  /** A hook runs just BEFORE a child starts (synchronous on purpose: what it does is done before the child's first step). 'sleep' makes that child only wait. */
  const hooks: {
    before?: (program: string, args: readonly string[]) => 'sleep' | { readonly say: string } | undefined;
  } = {};
  /** A child that only says its words on stderr and ends with 128, as git does after a broken ssh. */
  const saying = (words: string): readonly [string, readonly string[]] => [
    'sh',
    ['-c', 'printf "%s\\n" "$0" >&2; exit 128', words],
  ];
  // The kernel's REAL process adapter: its limits, its abort, its process groups. Only the address is swapped for a local bare repository
  // and a hook may make a child only wait, so a row can cut a clone short.
  const realSpawn = bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: parent });
  const swapped = (args: readonly string[]): readonly string[] => args.map(arg => (arg === ADDRESS ? bare : arg));
  const host: SpawnPort = {
    run: async (program, args, opts) => {
      calls.push({ program, args, env: opts?.env as Record<string, string> | undefined });
      const hook = hooks.before?.(program, args);
      if (typeof hook === 'object') return await realSpawn.run(...saying(hook.say), opts);
      return hook === 'sleep'
        ? await realSpawn.run('sleep', ['30'], opts)
        : await realSpawn.run(program, swapped(args), opts);
    },
    runBytes: async (program, args, opts) => await realSpawn.runBytes(program, swapped(args), opts),
    start: (program, args, opts) => {
      calls.push({ program, args, env: opts?.env as Record<string, string> | undefined });
      const hook = hooks.before?.(program, args);
      if (typeof hook === 'object') return realSpawn.start(...saying(hook.say), opts);
      return hook === 'sleep' ? realSpawn.start('sleep', ['30'], opts) : realSpawn.start(program, swapped(args), opts);
    },
  };
  const pins = new PinRegistry(() => platformRootPinner());
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: join(parent, 'fy-home'), plugin: 'git-accounts', worktrees: join(parent, 'worktrees') },
    ['imports'],
    () => undefined,
    { pins, pinWrite: () => true },
  );
  const programs = ['git', 'mkdir', 'mv', 'find', 'rmdir'];
  const kernel = {
    roots,
    spawn: restrictSpawn('git-accounts', programs, host, undefined, pins),
    clock: {
      after: (delay: number, fn: () => void) => {
        const timer = setTimeout(fn, delay);
        timer.unref();
        return () => clearTimeout(timer);
      },
    },
    paths: { home: () => user },
  } as unknown as Pick<KernelPorts, 'roots' | 'spawn' | 'paths' | 'clock'>;
  // A stand-in for the folder explorer's gate (another package's code is not imported): a real folder, held by its real path,
  // names read from the disk itself; only a place under the user's home is allowed.
  const verdict: FolderGateVerdict = async real =>
    real === user || real.startsWith(`${user}/`) ? undefined : 'outside';
  const viewOf = (real: string): FolderNamesView => ({
    real,
    entries: async limit => {
      const names = await readdir(real, { withFileTypes: true });
      return {
        entries: names
          .slice(0, limit)
          .map(entry => ({ name: entry.name, kind: entry.isDirectory() ? ('directory' as const) : ('file' as const) })),
        more: names.length > limit,
      };
    },
    lookup: async name => {
      try {
        return (await lstat(join(real, name))).isSymbolicLink() ? 'link' : 'present';
      } catch {
        return 'missing';
      }
    },
    device: async rel => {
      try {
        return String((await stat(join(real, rel))).dev);
      } catch {
        return undefined;
      }
    },
    close: async () => undefined,
  });
  const gate: FolderGate = {
    verdict,
    open: async path => {
      const real = await realpath(path).catch(() => undefined);
      if (real === undefined) return { ok: false, reason: 'refused' };
      if ((await verdict(real)) !== undefined) return { ok: false, reason: 'outside' };
      return (await stat(real)).isDirectory()
        ? { ok: true, folder: viewOf(real) }
        : { ok: false, reason: 'not_folder' };
    },
  };
  const disk = new CopyDisk(kernel);
  const run = (base: string, extra: Partial<CopyRun> = {}): CopyRun => ({
    mode: 'own-folder',
    base,
    name: 'home-manager',
    job: crypto.randomUUID(),
    address: ADDRESS,
    env: { ...NO_MACHINE_SETTINGS, GIT_ALLOW_PROTOCOL: 'ssh:file' }, // the test transport is a local path; the daemon's own is ssh alone (environment.ts)
    verdict,
    gate,
    signal: new AbortController().signal,
    progress: () => undefined,
    moveT: true,
    login: 'octo-fake',
    ...extra,
  });
  return {
    parent,
    user,
    outside,
    bare,
    work,
    calls,
    hooks,
    disk,
    run,
    gate,
    done: async () => rm(parent, { recursive: true, force: true }),
  };
}
