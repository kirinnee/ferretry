import { expect, test } from 'bun:test';
import { machinePressure } from '../../../host/adapters/machine-pressure.ts';

test('the real host exposes finite pressure numbers and no process identities', () => {
  const reading = machinePressure();
  expect(Object.keys(reading).sort()).toEqual(['daemonRssBytes', 'freeMemoryRatio', 'loadPerCpu']);
  for (const value of Object.values(reading)) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  }
  expect(reading.freeMemoryRatio).toBeLessThanOrEqual(1);
  expect(reading.daemonRssBytes).toBeGreaterThan(0);
});
