/**
 * The repository walk's SPEED (owner, 2026-11-16: speed claims live in `tests/perf/`, the answers in the unit and integration
 * tiers). The walk once cost ~1 folder/s and pinned a core: the sign-in look of a folder was redone for every ancestor of every
 * child (a wide project folder was listed again per child), so a 200-folder project took ~20 s and 1,700 folders never finished.
 * A look is now one per folder per scan, so 1,000 folders must scan inside 2 s of the walk's own work. Over a REAL disk the
 * floor is the machine's file calls (about twenty per folder): measured on a loaded 32-core box (load ~20), 200 folders took
 * 13.9 s before and 1.1 s after, and 1,000 folders 118.9 s before and 5.0 s after.
 *
 * The memory walk is judged by a percentile (`callProblems`, owner rule 2026-12-17: never the max of one sample): it is ~70 ms,
 * so it runs 11 times (p90) on the same 1,000 folders and the same 2 s. That clock guards the walk's own algorithm.
 *
 * The DISK walk is NOT on the clock. Its time is the machine's file calls plus whatever else the box is doing: on a CI runner
 * sharing a core with the other perf process the same walk read p90 5.4-6.0 s against 4.0 s locally, so any budget close enough
 * to catch the old bug flaked. What the old bug changed is deterministic: it made MORE file calls per folder (the wide project
 * folder was listed and every ancestor's sign-in markers were looked up again for each child: ~85 calls per folder against 24),
 * so the test counts the calls the walk makes through the kernel's roots port (every handle call but the pure `root` and
 * `resolve`) and asserts at most 24 per folder plus a fixed part of 100. Measured on this walk: exactly 24 per folder + 39 fixed,
 * at 50, 100 and 200 folders alike (2,439 calls for 100), and about 85 per folder with the scan's look memory turned off. A count
 * does not depend on the size of the fixture, so 200 folders prove it as well as 1,000; it needs only enough folders for ONE extra
 * call per folder to pass the fixed slack (100 - 39 = 61 calls, so more than 61 folders). The walk runs once.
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

describe('the repository walk is fast on a wide project', () => {
  test(`${FOLDERS} folders are walked in under ${BUDGET_MS} ms (the walk's own work, no disk)`, async () => {
    const { durations, last: found } = await timeCalls(
      () => scanRepos('/home/me/work', { browser: memoryBrowser('/home/me/work') }),
      CALLS,
    );
    console.info(`memory walk: ${describeCalls(durations, BUDGET_MS)}`);
    expect(found.truncated).toBe(false);
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });

  test(`${DISK_FOLDERS} real folders on a disk make at most ${CALLS_PER_FOLDER} file calls each (+ ${FIXED_CALLS}) through the real imports root`, async () => {
    const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-walk-perf-`));
    parents.push(parent);
    const user = join(parent, 'user');
    const project = join(user, 'work');
    await mkdir(join(parent, 'fy-home', 'state'), { recursive: true });
    for (let at = 0; at < DISK_FOLDERS; at += 100)
      await Promise.all(Array.from({ length: 100 }, (_, i) => mkdir(join(project, `d${at + i}`), { recursive: true })));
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
    // The folders ABOVE the fixture (the host's temp folder) are not what is measured: looked at as clear, as the integration tier does.
    const browser: FolderBrowser = {
      ...real,
      holdsSignIn: path => (isAtOrUnder(path, parent) ? real.holdsSignIn(path) : Promise.resolve(false)),
    };
    const found = await scanRepos(project, { browser });
    const calls = fileCalls(tally);
    const bound = DISK_FOLDERS * CALLS_PER_FOLDER + FIXED_CALLS;
    console.info(
      `disk walk: ${calls} file calls for ${DISK_FOLDERS} folders (${(calls / DISK_FOLDERS).toFixed(1)} each, bound ${bound}) ${JSON.stringify(Object.fromEntries(tally))}`,
    );
    expect(found.truncated).toBe(false);
    expect(calls).toBeLessThanOrEqual(bound);
  }, 30_000);
});
