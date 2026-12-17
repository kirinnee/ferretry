/**
 * The repository walk's SPEED (owner, 2026-11-16: speed claims live in `tests/perf/`, the answers in the unit and integration
 * tiers). The walk once cost ~1 folder/s and pinned a core: the sign-in look of a folder was redone for every ancestor of every
 * child (a wide project folder was listed again per child), so a 200-folder project took ~20 s and 1,700 folders never finished.
 * A look is now one per folder per scan, so 1,000 folders must scan inside 2 s of the walk's own work. Over a REAL disk the
 * floor is the machine's file calls (about twenty per folder): measured on a loaded 32-core box (load ~20), 200 folders took
 * 13.9 s before and 1.1 s after, and 1,000 folders 118.9 s before and 5.0 s after, so the disk budget is 10 s.
 *
 * Each walk is timed many times and judged by a percentile (`callProblems`, owner rule 2026-12-17: never the max of one
 * sample). The memory walk is ~70 ms, so it runs 11 times (p90) on the same 1,000 folders and the same 2 s. The disk walk is
 * ~5 s, and 11 of those is a minute: its fixture is HALF the folders (500) under 5.5 s (the old 10 s times the measured 0.55), walked 11 times
 * over ONE fixture (the folders are made once, the walk is read-only). The walk is linear in the folders (measured: see the
 * pull request), so 500 folders under 5.5 s proves what 1,000 under 10 s did; the old walk (118.9 s at 1,000 folders, quadratic)
 * would take about 30 s at 500, still far over.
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
 * The disk walk's folders are half the full 1,000. Its cost is linear in the folders with a fixed part (measured, p90 of 11
 * walks at load ~20: 250 folders 2.4 s, 500 folders 4.0 s, 1,000 folders 7.3 s), so half the folders cost 0.55 of the full walk
 * and the budget is the old 10 s times that: 5.5 s.
 */
const DISK_FOLDERS = FOLDERS / 2;
const DISK_BUDGET_MS = 5_500;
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

  test(`${DISK_FOLDERS} real folders on a disk are walked in under ${DISK_BUDGET_MS} ms through the real imports root`, async () => {
    const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-walk-perf-`));
    parents.push(parent);
    const user = join(parent, 'user');
    const project = join(user, 'work');
    await mkdir(join(parent, 'fy-home', 'state'), { recursive: true });
    for (let at = 0; at < DISK_FOLDERS; at += 100)
      await Promise.all(Array.from({ length: 100 }, (_, i) => mkdir(join(project, `d${at + i}`), { recursive: true })));
    const pins = new PinRegistry(() => platformRootPinner());
    const roots = rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home: join(parent, 'fy-home'), plugin: 'projects', worktrees: `${join(parent, 'fy-home')}-w` },
      ['imports'],
      () => undefined,
      { pins },
    );
    const kernel = {
      roots,
      paths: { home: () => user },
      spawn: restrictSpawn('projects', ['mkdir', 'rmdir'], noSpawn, undefined, pins),
    };
    const real = kernelBrowser(kernel as unknown as Pick<KernelPorts, 'roots' | 'paths' | 'spawn'>);
    // The folders ABOVE the fixture (the host's temp folder) are not what is measured: looked at as clear, as the integration tier does.
    const browser: FolderBrowser = {
      ...real,
      holdsSignIn: path => (isAtOrUnder(path, parent) ? real.holdsSignIn(path) : Promise.resolve(false)),
    };
    const { durations, last: found } = await timeCalls(() => scanRepos(project, { browser }), CALLS);
    console.info(
      `disk walk: ${describeCalls(durations, DISK_BUDGET_MS)} [${durations.map(d => d.toFixed(0)).join(' ')}]`,
    );
    expect(found.truncated).toBe(false);
    expect(callProblems(durations, DISK_BUDGET_MS)).toEqual([]);
  }, 120_000);
});
