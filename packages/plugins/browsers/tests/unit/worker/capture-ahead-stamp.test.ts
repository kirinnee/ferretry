import { expect, it } from 'bun:test';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { BrowserCapture } from '../../../daemon/worker/capture/index.ts';

/**
 * Chrome 156 stamps a screencast frame with the time it PLANS to show it, about 10 ms after it hands the frame over; Chrome 154
 * stamped the past. A frame may only be sent once a clean field scan has ended after its stamp, so on 156 most frames were withheld
 * and a watcher's picture stood still for seconds.
 */
function screen() {
  let now = 1_000_000;
  const scans: number[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const page = {} as Page;
  const context = { pages: () => [page], on: () => undefined } as unknown as BrowserContext;
  Object.assign(page, { context: () => context, frames: () => [], isClosed: () => false, on: () => undefined });
  let waited: number[] = [];
  let duringWait: () => void = () => undefined;
  const session = {
    on: (name: string, heard: (event: unknown) => void) => listeners.set(name, heard),
    send: async (method: string) => {
      if (method !== 'DOM.performSearch') return {};
      scans.push(now);
      return { searchId: 'one', resultCount: 0 };
    },
  } as unknown as CDPSession;
  const capture = new BrowserCapture(
    async () => session,
    async () => {
      throw new Error('a clean page is never composed');
    },
    work => work,
    () => now,
    () => 1,
    async milliseconds => {
      waited.push(milliseconds);
      now += milliseconds;
      duringWait();
    },
  );
  return {
    waited: () => waited,
    scans,
    /** The clean scan before the first frame, as a cast starts with. */
    start: async () => {
      await capture.prepareFrames(page);
      waited = [];
    },
    /** A frame handed over now, stamped `ahead` ms from now. */
    frame: async (ahead: number) => {
      now += 16;
      return await capture.frame(page, 'pixels', (now + ahead) / 1000);
    },
    now: () => now,
    while: (work: () => void) => {
      duringWait = work;
    },
    aFieldTurnsIntoAPassword: () => listeners.get('DOM.attributeModified')?.({ name: 'type' }),
  };
}

it('sends a frame stamped a little ahead of the clock, after a scan that really ended past its stamp', async () => {
  const on = screen();
  await on.start();
  for (const ahead of [10, 12, 9, 25]) {
    const stamp = on.now() + 16 + ahead;
    expect(await on.frame(ahead)).toBe('pixels');
    expect(on.scans.at(-1)).toBeGreaterThanOrEqual(stamp);
  }
  expect(on.waited()).toEqual([10, 12, 9, 25]);
});

it('waits for no frame stamped in the past', async () => {
  const on = screen();
  await on.start();
  expect(await on.frame(-3)).toBe('pixels');
  expect(on.waited()).toEqual([]);
});

it('withholds a frame stamped far ahead, at once', async () => {
  const on = screen();
  await on.start();
  await expect(on.frame(5_000)).rejects.toThrow('no clean inspection');
  expect(on.waited()).toEqual([]);
});

it('withholds a frame when a field changed its type during the wait', async () => {
  const on = screen();
  await on.start();
  on.while(on.aFieldTurnsIntoAPassword);
  await expect(on.frame(10)).rejects.toThrow('no clean inspection');
});

it('withholds a frame stamped after a clean scan that its drawing may have preceded', async () => {
  const on = screen();
  await on.start();
  // The field was a password for a moment: the scan of the frame after that one is clean, and ends before the first is stamped.
  on.aFieldTurnsIntoAPassword();
  await expect(on.frame(-1)).rejects.toThrow('no clean inspection');
  await expect(on.frame(3)).rejects.toThrow('no clean inspection');
  expect(await on.frame(3)).toBe('pixels');
});
