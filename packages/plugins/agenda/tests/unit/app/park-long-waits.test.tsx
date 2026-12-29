/** The parking of long waits holds a saving back for one row only: the next one, on whatever clock, comes as it always did. */

import { afterEach, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type Mounted, mount } from '@ferretry/app/testing';
import { flushKept, KEPT_STORAGE_KEY, useKept } from '../../../app/hooks/use-kept.ts';
import { clearParked, parkWaits } from '../../support/app/park-long-waits.ts';

ensureDom();

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  flushKept();
  globalThis.localStorage.clear();
});

const stored = (): string => globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '';

it('a parked saving is written when the parking ends, and the next saving comes after its 400 ms again', async () => {
  const owner = {};
  let write: (next: () => string) => void = () => undefined;
  const Box = () => {
    write = useKept<string>(owner, 'd1/A1/words', { persist: true })[1];
    return null;
  };
  mounted = await mount(<Box />);

  const release = parkWaits();
  try {
    await interact(() => write(() => 'typed while parked'));
    expect(stored()).toBe('');
  } finally {
    release();
  }
  expect(stored()).toContain('typed while parked');

  const clock = installManualClock();
  try {
    await interact(() => write(() => 'typed after it'));
    await interact(() => clock.advance(399));
    expect(stored()).not.toContain('typed after it');
    await interact(() => clock.advance(1));
    expect(stored()).toContain('typed after it');
  } finally {
    clock.restore();
  }
});

it('a look that comes every 100 ms is parked too, a shorter one comes, and the timers are the same as before afterwards', () => {
  const clock = installManualClock();
  const before = globalThis.setInterval;
  const release = parkWaits();
  let looks = 0;
  let shorter = 0;
  const every = [setInterval(() => (looks += 1), 100), setInterval(() => (shorter += 1), 20)];
  try {
    clock.advance(500);
    expect([looks, shorter > 0]).toEqual([0, true]);
  } finally {
    for (const each of every) clearInterval(each);
    release();
    expect(globalThis.setInterval).toBe(before);
    clock.restore();
  }
});

it('timers of a row that are taken away before or after the parking ends leave the real ones, never parked ones', () => {
  const before = [globalThis.setTimeout, globalThis.setInterval];
  // Put in before the parking and taken away before it ends: the parking does not bring that clock back.
  const first = installManualClock();
  const releaseFirst = parkWaits();
  first.restore();
  releaseFirst();
  expect([globalThis.setTimeout, globalThis.setInterval]).toEqual(before);
  // Put in while it parks and taken away after it ended: what comes back then parks nothing.
  const clock = installManualClock();
  const release = parkWaits();
  const own = [globalThis.setTimeout, globalThis.setInterval] as const;
  release();
  [globalThis.setTimeout, globalThis.setInterval] = own;
  let waits = 0;
  const every = own[1](() => (waits += 1), 100);
  own[0](() => (waits += 10), 400);
  try {
    clock.advance(450);
    expect(waits).toBe(14);
    // And the next parking, or the end of the file, takes it away.
    clearParked();
    expect([globalThis.setTimeout, globalThis.setInterval]).not.toContain(own[0]);
    expect([globalThis.setTimeout, globalThis.setInterval]).not.toContain(own[1]);
  } finally {
    clearInterval(every);
    clock.restore();
  }
  expect([globalThis.setTimeout, globalThis.setInterval]).toEqual(before);
});
