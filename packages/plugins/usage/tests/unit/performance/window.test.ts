import { describe, expect, test } from 'bun:test';
import { Gauge, rate, round, Window } from '../../../daemon/lib/performance/window.ts';

describe('one profile window', () => {
  test('ranks what the loop, routes, programs and file calls did, by weight, and names no path', () => {
    const window = new Window(1_000);
    for (const lag of [0, 0, 10, 120, 300]) window.loopTick(lag);
    window.stall({ atMs: 5_000, durationMs: 300, during: ['usage/budget'] });
    window.stall({ atMs: 2_000, durationMs: 120, during: [] });
    for (const wall of [5, 15, 25]) window.route('GET /v1/a', wall, 200, 100);
    window.route('GET /v1/b', 1, 500, 40);
    window.childStarted('git status');
    window.childStarted('git status');
    window.childExited('git status', 30);
    window.childStarted('ls');
    window.fileOperation('readFile', 2);
    window.fileOperation('readFile', 4);
    window.fileOperation('stat', 1);
    const tables = window.tables(10_000);
    expect(tables.eventLoop).toMatchObject({
      ticks: 5,
      lag: { p50Ms: 10, p95Ms: 300, maxMs: 300 },
      blocksOver100Ms: 2,
      blocksOver250Ms: 1,
      blockedMs: 420,
      stalls: [{ atOffsetMs: 4_000, durationMs: 300, during: ['usage/budget'], stacks: [] }, { atOffsetMs: 1_000 }],
    });
    expect(tables.routes.map(row => [row.route, row.count, row.errors, row.bytes])).toEqual([
      ['GET /v1/a', 3, 0, { total: 300, max: 100 }],
      ['GET /v1/b', 1, 1, { total: 40, max: 40 }],
    ]);
    expect(tables.routes[0]?.wall).toEqual({ totalMs: 45, p50Ms: 15, p95Ms: 25, maxMs: 25 });
    expect(tables.childProcesses).toMatchObject({
      total: 3,
      perMinute: 18,
      commands: [
        { command: 'git status', count: 2, by: [{ activity: '(no named work)', count: 2 }] },
        { command: 'ls', count: 1 },
      ],
    });
    expect(tables.fileOperations).toMatchObject({
      total: 3,
      top: [{ operation: 'readFile', path: '(path not reported)', count: 2 }, { operation: 'stat' }],
    });
  });

  test('says where the sampled stacks spent their time, innermost frame first, with the repo path cut to the package', () => {
    const window = new Window(0);
    const hot = {
      frames: [{ name: 'hot', url: '/x/packages/plugins/usage/daemon/a.ts', line: 7 }, { name: '' }, { name: 'main' }],
    };
    window.samples([hot, hot, { frames: [{ name: 'cold' }] }, { frames: [] }]);
    const { cpuProfile } = window.tables(1_000);
    expect(cpuProfile.samples).toBe(3);
    expect(cpuProfile.self).toEqual([
      { frame: 'hot (plugins/usage/daemon/a.ts:7)', samples: 2, share: 0.67 },
      { frame: 'cold', samples: 1, share: 0.33 },
    ]);
    expect(cpuProfile.inclusive.find(row => row.frame === '(anonymous)')).toMatchObject({ samples: 2 });
    expect(cpuProfile.stacks[0]?.stack).toBe('hot (plugins/usage/daemon/a.ts:7) ← (anonymous) ← main');
  });

  test('keeps count, total and maximum exact however many calls, and samples the percentiles from a fixed set', () => {
    const window = new Window(0);
    for (let n = 1; n <= 5_000; n += 1) window.route('r', n, 200, 0);
    const row = window.tables(60_000).routes[0];
    expect(row).toMatchObject({ count: 5_000, perMinute: 5_000, wall: { totalMs: 12_502_500, maxMs: 5_000 } });
    expect(row?.wall.p50Ms).toBeGreaterThan(1_500);
  });

  test('rounds to two places, reads gauges as min, mean and max, and has no rate over no time', () => {
    const gauge = new Gauge();
    expect(gauge.stats()).toEqual({ min: 0, mean: 0, max: 0 });
    for (const value of [1, 2, 4.123]) gauge.add(value);
    expect(gauge.stats()).toEqual({ min: 1, mean: 2.37, max: 4.12 });
    expect(round(0.005)).toBe(0.01);
    expect(rate(5, 0, 1_000)).toBe(0);
  });
});
