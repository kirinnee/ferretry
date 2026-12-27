/** The parking of long waits holds a saving back for one row only: the next one, on whatever clock, comes as it always did. */

import { afterEach, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type Mounted, mount } from '@ferretry/app/testing';
import { flushKept, KEPT_STORAGE_KEY, useKept } from '../../../app/hooks/use-kept.ts';
import { parkWaits } from '../../support/app/park-long-waits.ts';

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
