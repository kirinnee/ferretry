/** What the device is written: every change after a short wait, an emptied text at once with it, and nothing at all when nothing changed. */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted, mount } from '@ferretry/app/testing';
import { flushKept, KEPT_STORAGE_KEY, useKept } from '../../../app/hooks/use-kept.ts';

ensureDom();

let clock: ManualClock;
let mounted: Mounted | undefined;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  flushKept();
  globalThis.localStorage.clear();
  clock.restore();
});

const KEY = 'd1/A1/words';
const stored = (): string => globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '';
const box = async (): Promise<(words: string) => Promise<void>> => {
  let write: (next: () => string) => void = () => undefined;
  const Box = () => {
    write = useKept<string>(box, KEY, { persist: true })[1];
    return null;
  };
  mounted = await mount(<Box />);
  return async words => {
    await interact(() => write(() => words));
    await interact(() => clock.advance(1_000));
  };
};

describe('a kept text', () => {
  it('writes a change, and clears the device when it is emptied', async () => {
    const write = await box();
    await write('a word');
    expect(stored()).toContain('a word');
    await write('');
    expect(stored()).not.toContain('a word');
  });

  it('writes nothing when nothing changed', async () => {
    const write = await box();
    await write('');
    expect(stored()).toBe('');
    await write('a word');
    globalThis.localStorage.removeItem(KEPT_STORAGE_KEY);
    await write('a word');
    expect(stored()).toBe('');
  });

  it('an empty write still clears words the device holds and this page never read', async () => {
    const write = await box();
    globalThis.localStorage.setItem(
      KEPT_STORAGE_KEY,
      JSON.stringify({ format: 1, kept: { [KEY]: { text: 'from another tab', at: Date.now() } } }),
    );
    await write('');
    expect(stored()).not.toContain('from another tab');
  });
});
