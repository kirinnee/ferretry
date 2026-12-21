import { expect, test } from 'bun:test';
import { machinePressure } from '../../../host/adapters/machine-pressure.ts';

test('the real host exposes finite pressure numbers and no process identities', () => {
  const reading = machinePressure();
  expect(Object.keys(reading).sort()).toEqual(
    process.platform === 'darwin'
      ? ['daemonRssBytes', 'loadPerCpu']
      : ['daemonRssBytes', 'freeMemoryRatio', 'loadPerCpu'],
  );
  for (const value of Object.values(reading)) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  }
  if (reading.freeMemoryRatio !== undefined) expect(reading.freeMemoryRatio).toBeLessThanOrEqual(1);
  expect(reading.daemonRssBytes).toBeGreaterThan(0);
});

test('Darwin omits the unavailable system-memory opinion while retaining load and daemon RSS', () => {
  const reading = machinePressure('darwin');
  expect(reading.freeMemoryRatio).toBeUndefined();
  expect(Object.keys(reading).sort()).toEqual(['daemonRssBytes', 'loadPerCpu']);
  expect(Number.isFinite(reading.loadPerCpu)).toBe(true);
  expect(reading.daemonRssBytes).toBeGreaterThan(0);
});
