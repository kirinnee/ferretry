import { expect, test } from 'bun:test';
import { DiskStartHold } from '../../../host/lib/disk-start-hold.ts';
import { MachineLoadGuard } from '../../../host/lib/machine-load-guard.ts';
import { MachineDiskReading, diskFreeFraction } from '../../../host/disk-pressure.ts';
import { armMachineLoadGuard } from '../../../host/machine-load-guard.ts';
const healthy = { loadPerCpu: 0, freeMemoryRatio: 0.5, daemonRssBytes: 1 };
const drain = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
test('disk joins the existing machine hold below 5% and releases at 6%, without flapping', () => {
  const guard = new MachineLoadGuard();
  expect(guard.sample(0, 0, healthy, 0.05).holdStarts).toBe(false);
  expect(guard.sample(1000, 0, healthy, 0.049)).toEqual({ shedOptional: true, holdStarts: true, reason: 'disk' });
  for (const fraction of [0.05, 0.059]) expect(guard.sample(2000, 0, healthy, fraction).holdStarts).toBe(true);
  expect(guard.sample(3000, 0, healthy, 0.06).holdStarts).toBe(false);
  expect(guard.sample(4000, 0, healthy, 0.055).holdStarts).toBe(false);
});
test.each([undefined, NaN, Infinity, -1, 1.1])('an unreadable disk %s clears only its own opinion', free => {
  const guard = new MachineLoadGuard();
  guard.sample(0, 0, healthy, 0.01);
  expect(guard.sample(1000, 0, healthy, free)).toEqual({ shedOptional: false, holdStarts: false, reason: 'healthy' });
  expect(guard.sample(2000, 0, { ...healthy, freeMemoryRatio: 0 }, free).holdStarts).toBe(true);
});
test('valid disk pressure remains useful when the other machine sample is unavailable', () => {
  const guard = new MachineLoadGuard();
  expect(guard.sample(0, 0, undefined, 0.01)).toEqual({ shedOptional: true, holdStarts: true, reason: 'disk' });
  expect(guard.sample(1000, 0, undefined, undefined)).toEqual({
    shedOptional: true,
    holdStarts: false,
    reason: 'unknown',
  });
  const disk = new DiskStartHold();
  expect(disk.sample(0)).toBe(true);
  expect(disk.sample(1)).toBe(false);
});
test.each([
  [5, 100, 0.05],
  [0, 100, 0],
  [100, 100, 1],
  [undefined, 100, undefined],
  [5, undefined, undefined],
  [NaN, 100, undefined],
  [1, Infinity, undefined],
  [-1, 100, undefined],
  [1, 0, undefined],
  [101, 100, undefined],
] as const)('disk facts %s / %s give %s', async (free, total, result) => {
  expect(await diskFreeFraction({ diskFreeBytes: async () => free, diskTotalBytes: async () => total }, '/home')).toBe(
    result,
  );
});
test('unreadable filesystem facts give no opinion', async () => {
  expect(
    await diskFreeFraction(
      {
        diskFreeBytes: async () => {
          throw new Error('unreadable');
        },
        diskTotalBytes: async () => 100,
      },
      '/home',
    ),
  ).toBeUndefined();
});
test('one asynchronous disk read at a time, old replies expire, and stopping discards late answers', async () => {
  let now = 0;
  let count = 0;
  let answer: ((value: number | undefined) => void) | undefined;
  const cache = new MachineDiskReading(
    async () => {
      count++;
      return await new Promise(resolve => {
        answer = resolve;
      });
    },
    () => now,
  );
  expect(cache.sample()).toBeUndefined();
  cache.sample();
  await drain();
  expect(count).toBe(1);
  answer!(0.02);
  await drain();
  expect(cache.sample()).toBe(0.02);
  await drain();
  expect(count).toBe(2);
  now = 5000;
  expect(cache.sample()).toBe(0.02);
  now = 5001;
  expect(cache.sample()).toBeUndefined();
  now = -1;
  expect(cache.sample()).toBeUndefined();
  cache.stop();
  answer!(0.01);
  await drain();
  expect(cache.sample()).toBeUndefined();
  expect(count).toBe(2);
});
test('a rejected disk read never freezes starts on stale evidence', async () => {
  const cache = new MachineDiskReading(
    async () => {
      throw new Error('statfs');
    },
    () => 0,
  );
  expect(cache.sample()).toBeUndefined();
  await drain();
  expect(cache.sample()).toBeUndefined();
  cache.stop();
});
test('the existing sampler and its one observer publish disk holds and stop polling together', async () => {
  let now = 0;
  let observe: ((lag: number) => void) | undefined;
  let free: number | undefined = 0.02;
  const guard = armMachineLoadGuard(
    {
      observe: fn => {
        observe = lag => fn(lag, now, () => []);
        return () => {
          observe = undefined;
        };
      },
    },
    () => healthy,
    () => now,
    { info: () => {} },
    async () => free,
  );
  await drain();
  now = 1000;
  observe!(0);
  expect(guard.view().reason).toBe('disk');
  free = 0.07;
  await drain();
  now = 2000;
  observe!(0);
  expect(guard.view().reason).toBe('healthy');
  await drain();
  now = 3000;
  observe!(0);
  expect(guard.view().holdStarts).toBe(false);
  guard.stop();
  expect(observe).toBeUndefined();
});
