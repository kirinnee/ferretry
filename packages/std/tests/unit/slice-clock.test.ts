import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ClockSources,
  cgroupChain,
  createSliceClock,
  fileSources,
  parseCpuStat,
  parseSchedstat,
  parseSteal,
} from '../../testing/slice-clock.ts';

/** Fake counters: the test moves the wall clock and each counter by hand, so no time is measured at all. */
const rig = (
  present: { sched?: boolean; throttle?: boolean; steal?: boolean } = { sched: true, throttle: true, steal: true },
) => {
  const state = { wall: 1_000, wait: 0, cpu: 0, throttled: 0, periods: 0, steal: 0 };
  const sources: ClockSources = {
    wallMs: () => state.wall,
    sched: present.sched ? () => ({ runQueueMs: state.wait, cpuMs: state.cpu }) : undefined,
    throttle: present.throttle ? () => ({ throttledMs: state.throttled, periods: state.periods }) : undefined,
    stealMs: present.steal ? () => state.steal : undefined,
  };
  return { state, clock: createSliceClock(sources) };
};

describe('the slice clock: run-queue wait', () => {
  it('should be plain wall time when nothing waited', () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 40;
    state.cpu += 40;
    expect(clock.now() - before).toBe(40);
  });

  it('should take run-queue wait off a slice (a fake schedstat)', () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 500;
    state.wait += 460;
    state.cpu += 40;
    expect(clock.now() - before).toBe(40);
    expect(clock.starvation().runQueueMs).toBe(460);
  });

  it('should still charge time spent blocked or working (only waiting for a core comes off)', () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 300; // blocked 300 ms: no CPU, no run-queue wait
    expect(clock.now() - before).toBe(300);
  });

  it('should be plain wall time with no schedstat at all (macOS)', () => {
    const { state, clock } = rig({});
    const before = clock.now();
    state.wall += 77;
    expect(clock.now() - before).toBe(77);
    expect(clock.starvation().sources).toEqual({ schedstat: false, cgroupThrottle: false, steal: false });
  });

  it('should never run backwards when a counter moves more than the wall clock', () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 10;
    state.wait += 25;
    expect(clock.now() - before).toBe(0);
  });
});

describe('the slice clock: cgroup quota throttling', () => {
  it('should take throttled time off a slice the thread was stopped for', () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 500;
    state.cpu += 12;
    state.throttled += 480;
    state.periods += 5;
    expect(clock.now() - before).toBe(20);
    expect(clock.starvation().throttledMs).toBe(480);
    expect(clock.starvation().starvedSamples).toBe(1);
  });

  it("should never go below the CPU the thread really used (the counter is the cgroup's, summed over CPUs)", () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 500;
    state.cpu += 450; // a real 450 ms of work
    state.throttled += 2_000; // four CPUs throttled for the whole time
    expect(clock.now() - before).toBe(450);
  });

  it('should not touch a slice in which nothing was throttled', () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 90;
    state.cpu += 90;
    expect(clock.now() - before).toBe(90);
    expect(clock.starvation().starvedSamples).toBe(0);
  });

  it('should take run-queue wait off first, then throttling off what is left', () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 600;
    state.wait += 100;
    state.cpu += 20;
    state.throttled += 400;
    expect(clock.now() - before).toBe(100);
  });

  it('should leave the slice alone where the machine publishes no throttling counter', () => {
    const { state, clock } = rig({ sched: true });
    const before = clock.now();
    state.wall += 500;
    state.cpu += 10;
    expect(clock.now() - before).toBe(500);
    expect(clock.starvation().sources.cgroupThrottle).toBe(false);
  });
});

describe('the slice clock: hypervisor steal', () => {
  it('should MARK a slice starved by steal and NOT take it off', () => {
    const { state, clock } = rig();
    const before = clock.now();
    state.wall += 300;
    state.cpu += 5;
    state.steal += 280;
    expect(clock.now() - before).toBe(300);
    expect(clock.starvation().stealMs).toBe(280);
    expect(clock.starvation().starvedSamples).toBe(1);
  });
});

describe('the parsers', () => {
  it('should read schedstat: on-CPU ns, run-queue-wait ns', () => {
    expect(parseSchedstat('2000000 5000000 7\n')).toEqual({ cpuMs: 2, runQueueMs: 5 });
    expect(parseSchedstat('')).toBeUndefined();
    expect(parseSchedstat('x y z')).toBeUndefined();
  });

  it('should read a cpu.stat with throttling, and refuse one without', () => {
    const text = 'usage_usec 5\nuser_usec 3\nnr_periods 40\nnr_throttled 7\nthrottled_usec 1234000\nnr_bursts 0\n';
    expect(parseCpuStat(text)).toEqual({ throttledMs: 1234, periods: 7 });
    expect(parseCpuStat('usage_usec 5\nuser_usec 3\n')).toBeUndefined();
  });

  it('should read steal from the aggregate cpu line of /proc/stat (10 ms ticks)', () => {
    expect(parseSteal('cpu  10 20 30 40 50 60 70 8 0 0\ncpu0 1 2 3 4 5 6 7 1 0 0\n')).toBe(80);
    expect(parseSteal('cpu0 1 2\n')).toBeUndefined();
  });

  it('should list the cgroup, then each ancestor, then the root', () => {
    expect(cgroupChain('0::/user.slice/a.service\n')).toEqual(['/user.slice/a.service', '/user.slice', '/']);
    expect(cgroupChain('0::/\n')).toEqual(['/']);
    expect(cgroupChain('1:cpu:/x\n')).toEqual([]);
  });
});

describe('the files a clock reads', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const fixture = () => {
    const root = mkdtempSync(join(tmpdir(), 'slice-clock-'));
    roots.push(root);
    mkdirSync(join(root, 'cg/svc'), { recursive: true });
    writeFileSync(join(root, 'schedstat'), '1000000 2000000 1\n');
    writeFileSync(join(root, 'cgroup'), '0::/svc\n');
    writeFileSync(join(root, 'cg/svc/cpu.stat'), 'nr_periods 1\nnr_throttled 0\nthrottled_usec 0\n');
    writeFileSync(join(root, 'cg/cpu.stat'), 'usage_usec 1\n');
    writeFileSync(join(root, 'stat'), 'cpu  1 2 3 4 5 6 7 0 0 0\n');
    return {
      root,
      paths: {
        schedstat: join(root, 'schedstat'),
        cgroupOfProcess: join(root, 'cgroup'),
        cgroupMount: join(root, 'cg'),
        procStat: join(root, 'stat'),
      },
    };
  };

  it('should read a fake cpu.stat and a fake schedstat through the real file readers', () => {
    const { root, paths } = fixture();
    const sources = fileSources(paths, 0);
    expect(sources.sched?.()).toEqual({ cpuMs: 1, runQueueMs: 2 });
    expect(sources.throttle?.()).toEqual({ throttledMs: 0, periods: 0 });
    writeFileSync(join(root, 'cg/svc/cpu.stat'), 'nr_periods 9\nnr_throttled 4\nthrottled_usec 750000\n');
    writeFileSync(join(root, 'schedstat'), '1500000 2000000 2\n');
    expect(sources.throttle?.()).toEqual({ throttledMs: 750, periods: 4 });
    expect(sources.sched?.()).toEqual({ cpuMs: 1.5, runQueueMs: 2 });
  });

  it("should subtract a fake cgroup's throttling end to end, and report a source it lacks as absent", () => {
    const { root, paths } = fixture();
    let wall = 100;
    const real = fileSources(paths, 0);
    const clock = createSliceClock({ ...real, wallMs: () => wall, stealMs: undefined });
    const before = clock.now();
    wall += 400;
    writeFileSync(join(root, 'cg/svc/cpu.stat'), 'nr_periods 9\nnr_throttled 4\nthrottled_usec 350000\n');
    expect(clock.now() - before).toBe(50);
    expect(clock.starvation().throttledMs).toBe(350);
    const bare = fileSources({ ...paths, cgroupOfProcess: join(root, 'missing'), schedstat: join(root, 'missing') });
    expect(bare.throttle).toBeUndefined();
    expect(bare.sched).toBeUndefined();
  });

  it('should skip a cgroup whose cpu.max says max: it has no quota to throttle on', () => {
    const { root, paths } = fixture();
    writeFileSync(join(root, 'cg/svc/cpu.max'), 'max 100000\n');
    expect(fileSources(paths, 0).throttle).toBeUndefined();
    writeFileSync(join(root, 'cg/svc/cpu.max'), '30000 100000\n');
    expect(fileSources(paths, 0).throttle?.()).toEqual({ throttledMs: 0, periods: 0 });
  });

  it('should find no throttling counter in a cgroup whose cpu.stat has none (the root)', () => {
    const { root, paths } = fixture();
    writeFileSync(join(root, 'cg/svc/cpu.stat'), 'usage_usec 1\n');
    expect(fileSources(paths, 0).throttle).toBeUndefined();
  });
});
