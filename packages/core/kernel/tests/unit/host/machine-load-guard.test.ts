import { describe, expect, test } from 'bun:test';
import { MachineLoadGuard } from '../../../host/lib/machine-load-guard.ts';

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
    expect(guard.sample(4000, 0, unsupported, 0.01)).toEqual({ shedOptional: true, holdStarts: true, reason: 'disk' });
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
    guard.sample(1000, 0, healthy, 0.5);
    expect(guard.strain()).toEqual({});
  });

  test('a nearly full disk and low memory are both named, with how much is free, whichever reason wins the hold', () => {
    const guard = new MachineLoadGuard();
    const hold = guard.sample(0, 0, { ...healthy, freeMemoryRatio: 0.03, loadPerCpu: 3 }, 0.02);
    expect(hold.reason).toBe('memory');
    expect(guard.strain()).toEqual({ disk: 0.02, memory: 0.03, load: 3 });
  });

  test('the disk stays named through its 5%-to-6% hysteresis and is dropped once released', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, healthy, 0.04);
    expect(guard.strain()).toEqual({ disk: 0.04 });
    guard.sample(1000, 0, healthy, 0.055);
    expect(guard.strain()).toEqual({ disk: 0.055 });
    guard.sample(2000, 0, healthy, 0.06);
    expect(guard.strain()).toEqual({});
  });

  test('the daemon own memory is named by its size', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, { ...healthy, daemonRssBytes: 5 * 1024 ** 3 });
    expect(guard.strain()).toEqual({ daemonMemoryBytes: 5 * 1024 ** 3, diskUnread: true });
  });

  test('an unreadable pressure sample still names a known full disk and says nothing about memory', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, undefined, 0.01);
    expect(guard.strain()).toEqual({ disk: 0.01 });
    guard.sample(1000, 0, undefined, undefined);
    expect(guard.strain()).toEqual({ diskUnread: true });
  });

  test('a missing, invalid or out-of-range disk reading is named unread, and ends nothing on its own', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, healthy, 0.02);
    expect(guard.strain()).toEqual({ disk: 0.02 });
    for (const [at, bad] of [
      [1000, undefined],
      [2000, Number.NaN],
      [3000, -0.1],
      [4000, 1.5],
    ] as const) {
      guard.sample(at, 0, healthy, bad);
      expect(guard.strain()).toEqual({ diskUnread: true });
    }
    guard.sample(5000, 0, { ...healthy, freeMemoryRatio: 0.03 }, undefined);
    expect(guard.strain()).toEqual({ memory: 0.03, diskUnread: true });
  });

  test('a caller cannot change the shared strain through a returned snapshot', () => {
    const guard = new MachineLoadGuard();
    guard.sample(0, 0, healthy, 0.01);
    Reflect.set(guard.strain(), 'disk', 0.9);
    expect(guard.strain()).toEqual({ disk: 0.01 });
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
