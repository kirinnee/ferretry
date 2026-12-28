import { describe, expect, test } from 'bun:test';
import { MachineLoadGuard } from '../../../host/lib/machine-load-guard.ts';
import type { DiskSpace, LoopPort, MachinePressure } from '../../../contract/ports.ts';
import { armMachineLoadGuard } from '../../../host/machine-load-guard.ts';
import { shareFree } from '../../support/disk-space.ts';

const healthy = { loadPerCpu: 0.5, freeMemoryRatio: 0.5, daemonRssBytes: 1024 ** 3 };

describe('machine pressure', () => {
  test('a caller cannot change the shared decision through a returned snapshot', () => {
    const guard = new MachineLoadGuard();
    Reflect.set(guard.view(), 'holdStarts', true);
    expect(guard.view().holdStarts).toBe(false);
    Reflect.set(guard.sample(0, 3_000, healthy), 'holdStarts', false);
    expect(guard.view().holdStarts).toBe(true);
    Reflect.set(guard.sample(1_000, 0, undefined), 'shedOptional', false);
    expect(guard.view().shedOptional).toBe(true);
  });

  test('sheds optional work after one full minute of delay, and clears on recovery', () => {
    const guard = new MachineLoadGuard();
    expect(guard.view().reason).toBe('healthy');
    expect(guard.sample(0, 501, healthy).shedOptional).toBe(false);
    expect(guard.sample(59_999, 501, healthy).shedOptional).toBe(false);
    expect(guard.sample(60_000, 501, healthy)).toEqual({
      shedOptional: true,
      holdStarts: false,
      reason: 'delay',
    });
    expect(guard.sample(60_001, 500, healthy).shedOptional).toBe(false);
    expect(guard.sample(120_000, 501, healthy).shedOptional).toBe(false);
  });

  test('a short quiet gap resets the sustained-delay window', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 900, healthy);
    guard.sample(59_000, 0, healthy);
    expect(guard.sample(60_000, 900, healthy).shedOptional).toBe(false);
    expect(guard.sample(120_000, 900, healthy).shedOptional).toBe(true);
  });

  test('the severe-delay and memory boundaries do not widen a hold', () => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(0, 2_000, { ...healthy, freeMemoryRatio: 0.05 })).toEqual({
      shedOptional: false,
      holdStarts: false,
      reason: 'healthy',
    });
  });

  test.each([
    { lag: 2_001, pressure: healthy, reason: 'delay' },
    { lag: 0, pressure: { ...healthy, loadPerCpu: 2 }, reason: 'load' },
    { lag: 0, pressure: { ...healthy, freeMemoryRatio: 0.049 }, reason: 'memory' },
    { lag: 0, pressure: { ...healthy, daemonRssBytes: 4 * 1024 ** 3 }, reason: 'daemon-memory' },
  ])('holds starts immediately for $reason', ({ lag, pressure, reason }) => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(0, lag, pressure)).toEqual({ shedOptional: true, holdStarts: true, reason });
    expect(guard.sample(1_000, 0, healthy).holdStarts).toBe(false);
  });

  test.each([
    undefined,
    { ...healthy, loadPerCpu: Number.NaN },
    { ...healthy, daemonRssBytes: Number.POSITIVE_INFINITY },
    { ...healthy, freeMemoryRatio: -0.1 },
    { ...healthy, freeMemoryRatio: 1.1 },
  ])('an unreadable pressure measurement sheds optional work without holding fleet starts', pressure => {
    expect(new MachineLoadGuard().sample(0, 0, pressure)).toEqual({
      shedOptional: true,
      holdStarts: false,
      reason: 'unknown',
    });
  });

  test('a backwards clock and invalid lag refuse to clear a hold', () => {
    const guard = new MachineLoadGuard();
    guard.sample(100, 3_000, healthy);
    expect(guard.sample(99, 0, healthy).reason).toBe('unknown');
    expect(guard.sample(101, -1, healthy).reason).toBe('unknown');
    expect(guard.sample(102, 0, healthy).reason).toBe('healthy');
  });

  test('unsupported system memory is no missing reading and leaves the other pressure holds active', () => {
    const guard = new MachineLoadGuard();
    const unsupported = { loadPerCpu: 0, daemonRssBytes: 1 };
    expect(guard.sample(0, 0, unsupported)).toEqual({ shedOptional: false, holdStarts: false, reason: 'healthy' });
    expect(guard.pressure()?.freeMemoryRatio).toBeUndefined();
    expect(guard.sample(1000, 0, { ...unsupported, daemonRssBytes: 4 * 1024 ** 3 }).reason).toBe('daemon-memory');
    expect(guard.sample(2000, 0, { ...unsupported, loadPerCpu: 2 }).reason).toBe('load');
    expect(guard.sample(3000, 2001, unsupported).reason).toBe('delay');
    expect(guard.sample(4000, 0, unsupported, shareFree(0.01))).toMatchObject({
      ...{ shedOptional: true, holdStarts: true, reason: 'disk' },
    });
  });

  test('limits are injected without borrowing a global clock', () => {
    const guard = new MachineLoadGuard({
      shedLagMs: 10,
      shedAfterMs: 20,
      holdLagMs: 40,
      maxLoadPerCpu: 10,
      minFreeMemoryRatio: 0.01,
      maxDaemonRssBytes: 10 * 1024 ** 3,
    });
    guard.sample(0, 11, healthy);
    expect(guard.sample(20, 11, healthy).shedOptional).toBe(true);
  });
});

describe('machine strain (what the hold stands on, and how full)', () => {
  test('nothing is strained while the machine is healthy', () => {
    const guard = new MachineLoadGuard();
    expect(guard.strain()).toEqual({});
    guard.sample(0, 0, healthy);
    expect(guard.strain()).toEqual({ diskUnread: true });
    guard.sample(1000, 0, healthy, shareFree(0.5));
    expect(guard.strain()).toEqual({});
  });

  test('a nearly full disk and low memory are both named, with how much is free, whichever reason wins the hold', () => {
    const guard = new MachineLoadGuard();
    const hold = guard.sample(0, 0, { ...healthy, freeMemoryRatio: 0.03, loadPerCpu: 3 }, shareFree(0.02));
    expect(hold.reason).toBe('memory');
    expect(guard.strain()).toEqual({ disk: 0.02, memory: 0.03, load: 3 });
  });

  test('the disk stays named through its 5%-to-6% hysteresis and is dropped once released', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, healthy, shareFree(0.04));
    expect(guard.strain()).toEqual({ disk: 0.04 });
    guard.sample(1000, 0, healthy, shareFree(0.055));
    expect(guard.strain()).toEqual({ disk: 0.055 });
    guard.sample(2000, 0, healthy, shareFree(0.06));
    expect(guard.strain()).toEqual({});
  });

  test('the daemon own memory is named by its size', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, { ...healthy, daemonRssBytes: 5 * 1024 ** 3 });
    expect(guard.strain()).toEqual({ daemonMemoryBytes: 5 * 1024 ** 3, diskUnread: true });
  });

  test('an unreadable pressure sample still names a known full disk and says nothing about memory', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, undefined, shareFree(0.01));
    expect(guard.strain()).toEqual({ disk: 0.01 });
    guard.sample(1000, 0, undefined, undefined);
    expect(guard.strain()).toEqual({ diskUnread: true });
  });

  test('a missing, invalid or out-of-range disk reading is named unread, and ends nothing on its own', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, healthy, shareFree(0.02));
    expect(guard.strain()).toEqual({ disk: 0.02 });
    for (const [at, bad] of [
      [1000, undefined],
      [2000, Number.NaN],
      [3000, -0.1],
      [4000, 1.5],
    ] as const) {
      guard.sample(at, 0, healthy, bad === undefined ? undefined : shareFree(bad));
      expect(guard.strain()).toEqual({ diskUnread: true });
    }
    guard.sample(5000, 0, { ...healthy, freeMemoryRatio: 0.03 }, undefined);
    expect(guard.strain()).toEqual({ memory: 0.03, diskUnread: true });
  });

  test('a caller cannot change the shared strain through a returned snapshot', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, healthy, shareFree(0.01));
    Reflect.set(guard.strain(), 'disk', 0.9);
    expect(guard.strain()).toEqual({ disk: 0.01 });
  });
});

describe("machine pressure: the whole machine's stalls hold starts, with two lines each so it does not flap", () => {
  const at = (n: number) => n * 1_000;
  const stalled = (stalls: { cpu?: number; memory?: number; io?: number }) => ({ ...healthy, stalls });

  test.each([
    ['cpu', 50, 25],
    ['memory', 10, 2],
    ['io', 25, 10],
  ] as const)('%s stall: closes at %i %%, stays closed above %i %%, reopens at or below it', (key, close, reopen) => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(at(1), 0, stalled({ [key]: close - 0.1 })).holdStarts).toBe(false);
    expect(guard.sample(at(2), 0, stalled({ [key]: close }))).toMatchObject({ holdStarts: true, reason: 'load' });
    // between the two lines it stays closed (no flapping on a reading that hovers)
    expect(guard.sample(at(3), 0, stalled({ [key]: reopen + 0.1 })).holdStarts).toBe(true);
    expect(guard.sample(at(4), 0, stalled({ [key]: close - 1 })).holdStarts).toBe(true);
    // at or below the reopen line it opens again, and only a new close line shuts it
    expect(guard.sample(at(5), 0, stalled({ [key]: reopen })).holdStarts).toBe(false);
    expect(guard.sample(at(6), 0, stalled({ [key]: close - 0.1 })).holdStarts).toBe(false);
  });

  test("a high CPU stall holds starts even when the load average and memory look fine (another project's builds)", () => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(at(1), 0, stalled({ cpu: 80 }))).toMatchObject({ holdStarts: true, reason: 'load' });
    expect(guard.sample(at(2), 0, stalled({ cpu: 5 })).holdStarts).toBe(false);
  });

  test('a signal with no reading, or an unusable one, has no opinion; the others still decide', () => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(at(1), 0, healthy).holdStarts).toBe(false);
    expect(guard.sample(at(2), 0, stalled({})).holdStarts).toBe(false);
    expect(guard.sample(at(3), 0, stalled({ cpu: Number.NaN, memory: -1, io: 101 })).holdStarts).toBe(false);
    expect(guard.sample(at(4), 0, stalled({ cpu: Number.NaN, memory: 40 })).holdStarts).toBe(true);
    // the reading disappearing (the file went away) opens that signal; it is never kept closed by a stale number
    expect(guard.sample(at(5), 0, healthy).holdStarts).toBe(false);
  });

  test('an unreadable whole sample resets the stall lines too', () => {
    const guard = new MachineLoadGuard();
    guard.sample(at(1), 0, stalled({ cpu: 90 }));
    guard.sample(at(2), 0, undefined);
    expect(guard.sample(at(3), 0, stalled({ cpu: 30 })).holdStarts).toBe(false);
  });

  test('the sample the guard last stood on carries the stalls, for a reader of the pressure', () => {
    const guard = new MachineLoadGuard();
    guard.sample(at(1), 0, stalled({ cpu: 12 }));
    expect(guard.pressure()?.stalls).toEqual({ cpu: 12 });
  });
});

describe('what the strain names, whichever reason wins', () => {
  test('load, a late loop, memory and the daemon are each named while over their own line', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 2_001, { loadPerCpu: 3, freeMemoryRatio: 0.01, daemonRssBytes: 5 * 1024 ** 3 });
    expect(guard.view().reason).toBe('daemon-memory');
    expect(guard.strain()).toEqual({
      diskUnread: true,
      memory: 0.01,
      daemonMemoryBytes: 5 * 1024 ** 3,
      load: 3,
      delayed: true,
    });
    guard.sample(1_000, 0, healthy);
    expect(guard.strain()).toEqual({ diskUnread: true });
  });

  test('a loop slow for a full minute is delayed, a short slowness is not', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 501, healthy);
    expect(guard.strain().delayed).toBeUndefined();
    guard.sample(60_000, 501, healthy);
    expect(guard.strain().delayed).toBe(true);
  });
});

describe('machine pressure: when ONLY the CPU holds starts', () => {
  const ok = { ...healthy, freeMemoryRatio: 0.5 };
  const fine = shareFree(0.5);
  const busy = { ...ok, loadPerCpu: 4 };
  const sample = (
    pressure: Parameters<MachineLoadGuard['sample']>[2],
    lag = 0,
    ...disk: [] | [DiskSpace | undefined]
  ) => new MachineLoadGuard().sample(0, lag, pressure, disk.length === 0 ? fine : disk[0]);

  test.each([
    ['a high load average', { ...ok, loadPerCpu: 4.97 }],
    ['a closed CPU stall', { ...ok, stalls: { cpu: 80 } }],
    ['both', { ...ok, loadPerCpu: 4.97, stalls: { cpu: 80, memory: 0, io: 0 } }],
  ])('is flagged for %s', (_name, pressure) => {
    const hold = sample(pressure);
    expect(hold.holdStarts).toBe(true);
    expect(hold.cpuOnly).toBe(true);
  });

  test.each([
    ['low free memory', { ...ok, loadPerCpu: 4, freeMemoryRatio: 0.04 }, 0],
    ['daemon memory', { ...ok, loadPerCpu: 4, daemonRssBytes: 4 * 1024 ** 3 }, 0],
    ['a closed memory stall', { ...ok, loadPerCpu: 4, stalls: { cpu: 80, memory: 20 } }, 0],
    ['a closed IO stall', { ...ok, loadPerCpu: 4, stalls: { cpu: 80, io: 40 } }, 0],
    ['a slow daemon loop', { ...ok, loadPerCpu: 4 }, 2_001],
    ['free memory that cannot be read', { loadPerCpu: 4, daemonRssBytes: 1024 ** 3 }, 0],
  ])('is not flagged while %s also holds', (_name, pressure, lag) => {
    const hold = sample(pressure, lag);
    expect(hold.holdStarts).toBe(true);
    expect(hold.cpuOnly).toBeUndefined();
  });

  test('is not flagged with a nearly full disk, or a disk that cannot be read', () => {
    expect(sample({ ...ok, loadPerCpu: 4 }, 0, shareFree(0.01)).cpuOnly).toBeUndefined();
    expect(sample({ ...ok, loadPerCpu: 4 }, 0, undefined).cpuOnly).toBeUndefined();
  });

  test('is not flagged when nothing holds, and a memory stall that stays closed below its close line still blocks it', () => {
    expect(sample(ok).cpuOnly).toBeUndefined();
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, { ...ok, stalls: { memory: 20 } }, fine);
    // memory stall now 5 % (above its 2 % reopen line): still closed, so the CPU is not alone
    expect(guard.sample(1_000, 0, { ...ok, loadPerCpu: 4, stalls: { memory: 5 } }, fine).cpuOnly).toBeUndefined();
  });

  test('sustained lag at 501 ms with CPU high withholds the exception at a minute, then recovers', () => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(0, 501, busy, fine).cpuOnly).toBe(true);
    expect(guard.sample(59_999, 501, busy, fine).cpuOnly).toBe(true);
    expect(guard.sample(60_000, 501, busy, fine).cpuOnly).toBeUndefined();
    expect(guard.sample(60_001, 500, busy, fine).cpuOnly).toBe(true);
  });

  test('CPU and IO hysteresis: 25 closes, 11 stays closed, 10 opens', () => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(0, 0, { ...busy, stalls: { io: 25 } }, fine).cpuOnly).toBeUndefined();
    expect(guard.sample(1_000, 0, { ...busy, stalls: { io: 11 } }, fine).cpuOnly).toBeUndefined();
    expect(guard.sample(2_000, 0, { ...busy, stalls: { io: 10 } }, fine).cpuOnly).toBe(true);
  });

  test('CPU and disk hysteresis: 4.9% closes, 5.5% stays closed, 6% opens', () => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(0, 0, busy, shareFree(0.049)).cpuOnly).toBeUndefined();
    expect(guard.sample(1_000, 0, busy, shareFree(0.055)).cpuOnly).toBeUndefined();
    expect(guard.sample(2_000, 0, busy, shareFree(0.06)).cpuOnly).toBe(true);
  });

  test.each([
    undefined,
    { ...busy, loadPerCpu: Number.NaN },
    { ...busy, daemonRssBytes: Number.POSITIVE_INFINITY },
    { ...busy, freeMemoryRatio: -1 },
    { ...busy, freeMemoryRatio: 2 },
    { loadPerCpu: 4, daemonRssBytes: 1 },
  ])('a missing or invalid pressure reading forgets a previous CPU-only decision', pressure => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(0, 0, busy, fine).cpuOnly).toBe(true);
    expect(guard.sample(1_000, 0, pressure, fine).cpuOnly).toBeUndefined();
    expect(guard.sample(2_000, 0, busy, fine).cpuOnly).toBe(true);
  });

  test('a lost stall signal opens it instead of leaving a stale IO hold', () => {
    const guard = new MachineLoadGuard();
    expect(guard.sample(0, 0, { ...busy, stalls: { io: 25 } }, fine).cpuOnly).toBeUndefined();
    expect(guard.sample(1_000, 0, busy, fine).cpuOnly).toBe(true);
  });
});

test('the arm logs each changed CPU-only blocker once, including changes hidden by the winning load reason', async () => {
  let at = 0;
  let lagObserver: ((lag: number) => void) | undefined;
  let reading: MachinePressure | undefined = { ...healthy, loadPerCpu: 4 };
  let disk: DiskSpace | undefined = shareFree(0.5);
  const messages: unknown[] = [];
  const loop: Pick<LoopPort, 'observe'> = {
    observe: fn => {
      lagObserver = lag => fn(lag, at, () => []);
      return () => {
        lagObserver = undefined;
      };
    },
  };
  const guard = armMachineLoadGuard(
    loop,
    () => {
      if (reading === undefined) throw new Error('unread');
      return reading;
    },
    () => at,
    {
      info: (name, detail) => {
        if (name === 'kernel.cpu_only_withheld') messages.push(detail);
      },
    },
    async () => disk,
  );
  const look = async (lag = 0) => {
    // The disk reader is asynchronous; drain its small promise chain between samples.
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    at += 1_000;
    lagObserver?.(lag);
  };
  await look();
  messages.length = 0;
  const busy = { ...healthy, loadPerCpu: 4 };
  const cases = [
    { reason: 'memory', pressure: { ...busy, freeMemoryRatio: 0.04 }, lag: 0 },
    { reason: 'daemon memory', pressure: { ...busy, daemonRssBytes: 4 * 1024 ** 3 }, lag: 0 },
    { reason: 'lag', pressure: busy, lag: 2_001 },
    { reason: 'memory stall', pressure: { ...busy, stalls: { memory: 10 } }, lag: 0 },
    { reason: 'IO stall', pressure: { ...busy, stalls: { io: 25 } }, lag: 0 },
    { reason: 'unread reading', pressure: undefined, lag: 0 },
  ];
  for (const each of cases) {
    reading = each.pressure;
    const before = messages.length;
    await look(each.lag);
    expect(messages.slice(before)).toEqual([{ reason: each.reason }]);
    await look(each.lag);
    expect(messages).toHaveLength(before + 1);
  }
  reading = busy;
  disk = shareFree(0.049);
  await look(); // completes the preceding disk read and requests the new fraction
  await look();
  expect(messages.at(-1)).toEqual({ reason: 'disk' });
  const diskCount = messages.length;
  disk = shareFree(0.055);
  await look();
  await look();
  expect(messages).toHaveLength(diskCount);
  disk = shareFree(0.06);
  await look();
  await look();
  expect(guard.view().cpuOnly).toBe(true);
  expect(messages.at(-1)).toEqual({ reason: 'none' });
  guard.stop();
});
