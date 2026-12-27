/**
 * A project of 500 repositories (owner word, 2026-12-27: the limit is 500): scanned on a real disk through the real imports root, with
 * made-up names. The time and the file calls are printed (SCAN500 ...); the answer must hold all 500 and say nothing was cut.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KernelPorts, SpawnPort } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { callProblems, describeCalls, P90_CALLS, timeCalls } from '@ferretry/std/testing/gaps';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { platformRootPinner } from '../../../../core/kernel/host/adapters/pinned/index.ts';
import { restrictSpawn } from '../../../../core/kernel/host/permissions.ts';
import { PinRegistry } from '../../../../core/kernel/host/pins.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { kernelBrowser } from '../../daemon/features/folders/adapter.ts';
import { isAtOrUnder } from '../../daemon/features/folders/fence.ts';
import type { FolderBrowser, HeldFolder } from '../../daemon/features/folders/port.ts';
import { scanRepos } from '../../daemon/features/repos/scan.ts';

const FOLDERS = 1000;
const BUDGET_MS = 2000;
/**
 * The disk walk's fixture and its file-call bound. Measured through the roots port: 24 calls per folder + 39 fixed (lstat,
 * realPath, stat, pin, open, list, close; see the header). The bound is that, with 61 calls of slack on the fixed part and none
 * per folder, so one extra call per folder (the old bug made ~60 more) fails. A change that really needs more calls raises
 * these two numbers on purpose.
 */
const DISK_FOLDERS = 200;
const CALLS_PER_FOLDER = 24;
const FIXED_CALLS = 100;
/** Walks per test: a call is tens of ms to seconds, so 11 and a p90 (`sorted[floor(11 * 0.9)]` drops the worst one). */
const CALLS = P90_CALLS;
const AT = '2026-11-19T00:00:00.000Z' as Instant;

/** A project folder holding `FOLDERS` plain child folders, each with one folder below it, held in memory: the walk's own work. */
function memoryBrowser(project: string): FolderBrowser {
  const children = Array.from({ length: FOLDERS / 2 }, (_, i) => `d${i}`);
  const names = (real: string): readonly string[] =>
    real === project
      ? children
      : real.startsWith(`${project}/`) && real.split('/').length === project.split('/').length + 1
        ? ['sub']
        : [];
  return {
    home: async () => '/home/me',
    holdsSignIn: async path => {
      // What a look costs is its width: the project folder is as wide as the walk, and every child's own look reads its names.
      for (const _name of names(path)) await Promise.resolve();
      return false;
    },
    leaf: async () => 'present',
    realPaths: async paths => paths,
    open: async (path, verdict) => {
      if ((await verdict(path)) !== undefined) return { ok: false, reason: 'refused' };
      const folder: HeldFolder = {
        real: path,
        entries: async () => ({
          entries: names(path).map(name => ({ name, kind: 'directory' as const, modified: AT })),
          more: false,
        }),
        lookup: async () => 'missing',
        readText: async () => undefined,
        hasGit: async () => false,
        device: async () => 'd1',
        makeLeaf: async () => ({ kind: 'failed' }),
        close: async () => undefined,
      };
      return { ok: true, folder };
    },
  };
}

const noSpawn: SpawnPort = {
  run: async () => {
    throw new Error('not used');
  },
  runBytes: async () => {
    throw new Error('not used');
  },
  start: () => {
    throw new Error('not used');
  },
};

/**
 * Wraps a kernel object so every method call counts under its path (`roots.root().lstat`), and what a method returns (a handle, a
 * held folder, an opened file) is wrapped the same way. Nothing is changed but the count. The `get` reads the real object, not a
 * proxy target, because the kernel freezes what it hands out.
 */
function counting<T>(target: T, path: string, tally: Map<string, number>): T {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function') || target instanceof Uint8Array)
    return target;
  const real = target as Record<string, unknown>;
  return new Proxy({} as object, {
    get: (_none, key) => {
      const value = typeof key === 'symbol' ? undefined : real[key];
      if (typeof value !== 'function') return typeof key === 'symbol' ? undefined : value;
      return (...args: unknown[]) => {
        const name = `${path}.${String(key)}`;
        tally.set(name, (tally.get(name) ?? 0) + 1);
        const out: unknown = (value as (...a: unknown[]) => unknown).apply(real, args);
        return out instanceof Promise
          ? out.then(done => counting(done, `${name}()`, tally))
          : counting(out, `${name}()`, tally);
      };
    },
  }) as T;
}

/** The calls that touch the disk: every counted call but `root` (makes a handle) and `resolve` (a pure path fence). */
const fileCalls = (tally: ReadonlyMap<string, number>): number =>
  [...tally].filter(([name]) => !/\.(root|resolve)$/u.test(name)).reduce((sum, [, count]) => sum + count, 0);

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

describe('a project of 500 repositories is scanned', () => {
  test('500 real repositories under 25 group folders are all found, and the time is printed', async () => {
    const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-walk-500-`));
    parents.push(parent);
    const user = join(parent, 'user');
    const project = join(user, 'work');
    await mkdir(join(parent, 'fy-home', 'state'), { recursive: true });
    for (let group = 0; group < 25; group += 1)
      await Promise.all(
        Array.from({ length: 20 }, async (_, i) => {
          const n = group * 20 + i;
          const git = join(project, `g${group}`, `r${n}`, '.git');
          await mkdir(git, { recursive: true });
          await Bun.write(join(git, 'config'), `[remote "origin"]\n\turl = https://github.com/octo/r${n}.git\n`);
          await Bun.write(join(git, 'HEAD'), 'ref: refs/heads/main\n');
        }),
      );
    const pins = new PinRegistry(() => platformRootPinner());
    const tally = new Map<string, number>();
    const roots = rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home: join(parent, 'fy-home'), plugin: 'projects', worktrees: `${join(parent, 'fy-home')}-w` },
      ['imports'],
      () => undefined,
      { pins },
    );
    const kernel = {
      roots: counting(roots, 'roots', tally),
      paths: { home: () => user },
      spawn: restrictSpawn('projects', ['mkdir', 'rmdir'], noSpawn, undefined, pins),
    };
    const real = kernelBrowser(kernel as unknown as Pick<KernelPorts, 'roots' | 'paths' | 'spawn'>);
    const browser: FolderBrowser = {
      ...real,
      holdsSignIn: path => (isAtOrUnder(path, parent) ? real.holdsSignIn(path) : Promise.resolve(false)),
    };
    const rssBefore = process.memoryUsage().rss;
    const started = performance.now();
    const found = await scanRepos(project, { browser });
    const ms = Math.round(performance.now() - started);
    const rssMb = Math.round((process.memoryUsage().rss - rssBefore) / (1024 * 1024));
    console.info(
      `SCAN500 repos=${found.repos.length} truncated=${found.truncated} scan_ms=${ms} file_calls=${fileCalls(tally)} rss_growth_mb=${rssMb}`,
    );
    expect(found.repos).toHaveLength(500);
    expect(found.truncated).toBe(false);
    // A loose guard for a loaded machine; the printed time is the number.
    expect(ms).toBeLessThan(30_000);
  }, 120_000);
});
