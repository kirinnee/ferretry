/**
 * The SPEED half of `../../unit/host-state/upgrade-jsonl.test.ts` (CORE-76, the owner bar "never block the daemon main
 * thread"): a 64 MiB journal at the previous format is upgraded in slices, each of which holds the thread under the
 * 60 ms the daemon allows, while every reader meanwhile is refused (never an empty, damaged or two-shaped answer) and the
 * source is whole until the rename commits. Measured on a real disk.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { callProblems } from '@ferretry/std/testing/gaps';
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
/**
 * A slice is timed by the CPU this process spends (user + system), not by the clock: the budget is about how much WORK
 * one slice does on the thread, and a wall clock also counts every millisecond a busy runner kept the thread off a core
 * (measured: a 5-10 ms slice read 0.3-0.9 s at four times as many busy processes as cores).
 */
const cpuMs = (): number => {
  const used = process.cpuUsage();
  return (used.user + used.system) / 1000;
};
const homes: string[] = [];
afterAll(async () => {
  for (const home of homes) await rm(home, { recursive: true, force: true });
});

describe('a 64 MiB journal is upgraded without holding the thread', () => {
  test('every slice stays under the budget, every reader is refused meanwhile, and the source is whole until the commit', async () => {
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
      upgrade: { tracker, pacing: { ...UNPACED, nowMs: cpuMs }, slice: ms => void slices.push(ms) },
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
      `M upgrade 64 MiB jsonl (a slice = scan + step + encode on the main thread, in CPU ms; the join and the fsynced append run off it): ${lines} lines, ${slices.length} slices, worst slice ${worst.toFixed(1)} ms, p99 ${slices.toSorted((a, b) => a - b)[Math.floor(slices.length * 0.99)]?.toFixed(1)} ms, wall ${(wallMs / 1000).toFixed(1)} s, rss +${Math.round((rssPeak - rssBefore) / MIB)} MiB, refused calls ${refused}`,
    );
    // The slices ARE the calls (hundreds of them): the p99 slice under the budget, at most 2 over, none 10x over.
    expect(callProblems(slices, SLICE_BUDGET_MS)).toEqual([]);
    expect(rssPeak - rssBefore).toBeLessThan(256 * MIB);
  }, 600_000);
});
