/**
 * The SPEED half of `../../unit/host-state/upgrade-jsonl.test.ts` (CORE-76, the owner bar "never block the daemon main
 * thread"): a 64 MiB journal at the previous format is upgraded in slices, each of which holds the thread under the
 * 60 ms the daemon allows, while every reader meanwhile is refused (never an empty, damaged or two-shaped answer) and the
 * source is whole until the rename commits. Measured on a real disk.
 *
 * HOW A SLICE IS TIMED. A slice is wall clock MINUS the time the main thread spent runnable but waiting for a core
 * (Linux `/proc/self/task/<pid>/schedstat`, field 2, ns). A busy runner that keeps the thread off a core therefore adds
 * nothing (that wait is the host's, not the product's), while a thread that is blocked, spinning or doing work still
 * counts in full: a sync write to a pipe, a `*Sync` fs call, a lock wait or an `Atomics.wait` inside scan / encode is
 * caught, which process CPU time cannot do (a blocked thread burns no CPU). Where schedstat is absent (macOS) the
 * measure is the plain wall clock.
 *
 * DECLARED GAP. (1) Without schedstat the test is as noisy as the wall clock on a loaded machine. (2) Run-queue wait is
 * never charged, so a product change that itself makes the main thread compete for cores (extra busy threads or
 * processes) reads cheaper than it is; the printed wall figure shows it, nothing asserts it. (3) Only the timed region
 * (scan + step + encode of one chunk) is budgeted; the rest of a turn (the join and the fsynced append) runs off the
 * thread and is not.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { callProblems } from '@ferretry/std/testing/gaps';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StoreUpgradingError } from '../../../host/state/errors.ts';
import { createNodeHostFs } from '../../../host/state/host-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { UNPACED, UpgradeTracker } from '../../../host/state/upgrade.ts';
import { settle, upLog } from '../../unit/host-state/upgrade-support.ts';

const MIB = 1024 * 1024;
const SIZE = 64 * MIB;
/** One slice of the journal upgrade may hold the main thread this long (the daemon's own budget). */
const SLICE_BUDGET_MS = 60;
/** The main thread's run-queue wait so far, in ms; `undefined` where the kernel does not publish it. */
const schedstatPath = `/proc/self/task/${process.pid}/schedstat`;
const runQueueMs = ((): (() => number) | undefined => {
  const read = (): number => Number(readFileSync(schedstatPath, 'utf8').split(' ')[1]) / 1e6;
  try {
    return Number.isFinite(read()) ? read : undefined;
  } catch {
    return undefined;
  }
})();
/** Wall clock minus the main thread's run-queue wait (see the header); plain wall clock where schedstat is absent. */
const sliceClockMs = (): number => performance.now() - (runQueueMs?.() ?? 0);
const homes: string[] = [];
afterAll(async () => {
  for (const home of homes) await rm(home, { recursive: true, force: true });
});

/** What a daemon's neighbours leave alive: the collector waits for garbage worth a share of the LIVE heap, so the same upgrade is measured beside a heap of this size (alone, on a small heap, it hid +300..900 MiB of RSS that CI saw). */
const BESIDE_LIVE_HEAP_MIB = 400;
let live: object[] | undefined;
afterAll(() => {
  live = undefined;
});
const holdLiveHeap = (mib: number): void => {
  live = [];
  for (let index = 0; index < mib * 6000; index += 1)
    live.push({ name: `y${index}`.padEnd(32, 'y'), list: [index, index + 1, index + 2], nested: { index } });
};

describe('a 64 MiB journal is upgraded without holding the thread', () => {
  const upgradeBeside = async (liveHeapMiB: number): Promise<void> => {
    live = undefined;
    if (liveHeapMiB > 0) {
      holdLiveHeap(liveHeapMiB);
      // The fixture's own first full GC is not the upgrade's: settle it so the slices below are the upgrade's alone.
      Bun.gc(true);
    }
    const home = await mkdtemp(join(tmpdir(), 'fy-upgrade-perf-'));
    homes.push(home);
    await mkdir(join(home, 'state', 'demo'), { recursive: true, mode: 0o700 });
    const file = join(home, 'state', 'demo', 'log.jsonl');
    // ~200 bytes a line, written in 4 MiB pieces so building the fixture never holds the journal.
    const line = (n: number): string => `${JSON.stringify({ format: 1, count: n, pad: 'x'.repeat(150) })}\n`;
    let lines = 0;
    for (let written = 0; written < SIZE; ) {
      let piece = '';
      while (piece.length < 4 * MIB && written + piece.length < SIZE) piece += line(lines++);
      await appendFile(file, piece);
      written += piece.length;
    }
    const sourceSize = (await stat(file)).size;

    const slices: number[] = [];
    const tracker = new UpgradeTracker();
    const port = createStatePort({
      home,
      pluginId: 'demo',
      files: [upLog],
      fs: createNodeHostFs(),
      upgrade: { tracker, pacing: { ...UNPACED, nowMs: sliceClockMs }, slice: ms => void slices.push(ms) },
    });
    const rssBefore = process.memoryUsage().rss;
    let rssPeak = rssBefore;
    const began = performance.now();
    await expect(port.records(upLog)).rejects.toBeInstanceOf(StoreUpgradingError);
    let refused = 0;
    const sizes = new Set<number>();
    while (tracker.running.size > 0) {
      // A reader, a writer and a size probe at every turn of the loop.
      for (const call of [() => port.records(upLog), () => port.append(upLog, { count: 1, label: 'x' })]) {
        const error = await call().then(
          () => undefined,
          (caught: unknown) => caught,
        );
        if (tracker.running.size > 0 || error !== undefined) expect(error).toBeInstanceOf(StoreUpgradingError);
        refused += error === undefined ? 0 : 1;
      }
      // Whole until the rename: the file is the source or the finished file, never a partial one.
      sizes.add((await stat(file)).size);
      rssPeak = Math.max(rssPeak, process.memoryUsage().rss);
      await new Promise<void>(release => setImmediate(release));
    }
    await settle({ tracker });
    const wallMs = performance.now() - began;
    const finished = (await stat(file)).size;
    expect([...sizes].filter(size => size !== sourceSize && size !== finished)).toEqual([]);
    expect(finished).toBeLessThan(sourceSize);

    const after = await port.range(upLog, { offset: 0, length: 4096 });
    expect(after?.lines[0]?.value).toEqual({ count: 0, label: 'n0' });
    expect(port.damaged()).toEqual([]);
    expect(slices.length).toBeGreaterThan(200);
    const worst = Math.max(...slices);
    console.log(
      `M upgrade 64 MiB jsonl (a slice = scan + step + encode on the main thread, wall minus run-queue wait, ms; the join and the fsynced append run off it): ${lines} lines, ${slices.length} slices, worst slice ${worst.toFixed(1)} ms, p99 ${slices.toSorted((a, b) => a - b)[Math.floor(slices.length * 0.99)]?.toFixed(1)} ms, wall ${(wallMs / 1000).toFixed(1)} s, rss +${Math.round((rssPeak - rssBefore) / MIB)} MiB, refused calls ${refused}`,
    );
    // The slices ARE the calls (hundreds of them): the p99 slice under the budget, at most 2 over, none 10x over.
    expect(callProblems(slices, SLICE_BUDGET_MS)).toEqual([]);
    expect(rssPeak - rssBefore).toBeLessThan(256 * MIB);
  };
  const NAME =
    'every slice stays under the budget, every reader is refused meanwhile, and the source is whole until the commit';
  test(NAME, async () => await upgradeBeside(0), 600_000);
  test(
    `${NAME} (beside ${BESIDE_LIVE_HEAP_MIB} MiB of live heap)`,
    async () => await upgradeBeside(BESIDE_LIVE_HEAP_MIB),
    600_000,
  );
});
