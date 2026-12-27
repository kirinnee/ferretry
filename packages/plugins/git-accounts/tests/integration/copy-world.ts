/**
 * A real folder, a real git and the kernel's real held roots, for the copy's folder work. Only the transport is a stand-in: the ssh
 * address is handed to a local bare repository, and every child's program, arguments and environment is recorded.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KernelPorts, SpawnPort } from '@ferretry/kernel/contract';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { platformRootPinner } from '../../../../core/kernel/host/adapters/pinned/index.ts';
import { restrictSpawn } from '../../../../core/kernel/host/permissions.ts';
import { PinRegistry } from '../../../../core/kernel/host/pins.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { kernelBrowser } from '../../../projects/daemon/features/folders/adapter.ts';
import { isAtOrUnder } from '../../../projects/daemon/features/folders/fence.ts';
import { folderPolicy } from '../../../projects/daemon/features/folders/policy.ts';
import { CopyDisk, type CopyRun } from '../../daemon/features/copy/disk.ts';

export const ADDRESS = 'git@github.com:octo-fake/home-manager.git';

export const execute = async (program: string, args: readonly string[], cwd?: string, env?: Record<string, string>) => {
  const child = Bun.spawn([program, ...args], { cwd, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode, signal: null };
};
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];

export interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>> | undefined;
}

export async function copyWorld(options: { readonly commit?: boolean } = {}) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'fy-copy-')));
  const user = join(parent, 'user');
  const outside = join(parent, 'outside');
  const bare = join(outside, 'source.git');
  const work = join(outside, 'work');
  for (const path of [user, outside, work, join(parent, 'fy-home')]) await mkdir(path, { recursive: true });
  await execute('git', ['init', '--bare', '-b', 'main', bare]);
  if (options.commit !== false) {
    await execute('git', ['init', '-b', 'main', work]);
    await mkdir(join(work, 'sub'));
    await writeFile(join(work, 'a.txt'), 'from the repository');
    await writeFile(join(work, 'sub', 'b.txt'), 'b');
    await execute('git', [...ID, 'add', '.'], work);
    await execute('git', [...ID, 'commit', '-m', 'one'], work);
    await execute('git', ['push', bare, 'main'], work);
  }
  const calls: Call[] = [];
  /** A hook runs just BEFORE a child starts (synchronous on purpose: what it does is done before the child's first step). 'sleep' makes that child only wait. */
  const hooks: { before?: (program: string, args: readonly string[]) => 'sleep' | undefined } = {};
  const host: SpawnPort = {
    run: async (program, args, opts) => {
      calls.push({ program, args, env: opts?.env as Record<string, string> | undefined });
      hooks.before?.(program, args);
      return execute(
        program,
        args.map(arg => (arg === ADDRESS ? bare : arg)),
        opts?.cwd as string | undefined,
        opts?.env as Record<string, string> | undefined,
      );
    },
    runBytes: async () => {
      throw new Error('unused');
    },
    start: (program, args, opts) => {
      calls.push({ program, args, env: opts?.env as Record<string, string> | undefined });
      // A hook may answer 'sleep': this child then does nothing but wait (a clone still running when Cancel comes).
      const sleeping = hooks.before?.(program, args) === 'sleep';
      const argv = sleeping ? ['sleep', '30'] : [program, ...args.map(arg => (arg === ADDRESS ? bare : arg))];
      const child = Bun.spawn({
        cmd: argv,
        cwd: opts?.cwd as string,
        env: { ...process.env, ...(opts?.env as Record<string, string>) },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      return {
        pid: child.pid,
        stdout: child.stdout as unknown as ReadableStream<Uint8Array>,
        stderr: child.stderr as unknown as ReadableStream<Uint8Array>,
        write: () => undefined,
        kill: (signal?: string) => child.kill((signal ?? 'SIGTERM') as 'SIGTERM'),
        exited: child.exited,
        pipes: [],
        closePipes: () => undefined,
      };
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
    paths: { home: () => user },
  } as unknown as Pick<KernelPorts, 'roots' | 'spawn' | 'paths'>;
  const real = kernelBrowser(kernel);
  const browser = {
    ...real,
    holdsSignIn: (path: string) => (isAtOrUnder(path, user) ? real.holdsSignIn(path) : Promise.resolve(false)),
  };
  const policy = await folderPolicy(browser, user);
  const gate = {
    verdict: policy.verdict,
    open: async (path: string) => {
      const opened = await browser.open(path, policy.verdict);
      return opened.ok ? { ok: true as const, folder: opened.folder } : opened;
    },
  };
  const disk = new CopyDisk(kernel);
  const run = (base: string, extra: Partial<CopyRun> = {}): CopyRun => ({
    mode: 'own-folder',
    base,
    name: 'home-manager',
    job: crypto.randomUUID(),
    address: ADDRESS,
    env: { GIT_ALLOW_PROTOCOL: 'ssh:file' }, // the test transport is a local path; the daemon's own is ssh alone (environment.ts)
    verdict: policy.verdict,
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
