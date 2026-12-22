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
  const context = {
    pages: () => [page],
    on: () => undefined,
    newCDPSession: async () => session,
  } as unknown as BrowserContext;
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
    async () => {
      throw new Error("the guard listens and scans over a session of its own, never the page's shared one");
    },
    async () => {
      throw new Error('a clean page is never composed');
    },
    work => work,
    () => now,
    async milliseconds => {
      waited.push(milliseconds);
      now += milliseconds;
      duringWait();
    },
  );
  return {
    capture,
    page,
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
    /** A frame handed over now whose turn comes only after `meanwhile`: another frame was being checked. */
    held: async (ahead: number, meanwhile: () => Promise<unknown>) => {
      const [receivedAt, stamp] = [now, (now + ahead) / 1000];
      await meanwhile();
      return await capture.frame(page, 'pixels', stamp, receivedAt);
    },
    while: (work: () => void) => {
      duringWait = work;
    },
    aFieldTurnsPlain: () => listeners.get('DOM.attributeRemoved')?.({ name: 'type' }),
    emit: (name: string, event: unknown) => listeners.get(name)?.(event),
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
  on.while(on.aFieldTurnsPlain);
  await expect(on.frame(10)).rejects.toThrow('no clean inspection');
});

it('withholds a frame stamped after a clean scan that its drawing may have preceded', async () => {
  const on = screen();
  await on.start();
  // The field was a password for a moment: the scan of the frame after that one is clean, and ends before the first is stamped.
  on.aFieldTurnsPlain();
  await expect(on.frame(-1)).rejects.toThrow('no clean inspection');
  await expect(on.frame(3)).rejects.toThrow('no clean inspection');
  expect(await on.frame(3)).toBe('pixels');
});

it('withholds a frame that was already handed over when the clean scan before it ended, however far ahead its stamp', async () => {
  for (const ahead of [12, 25, 40, 60, 90]) {
    const on = screen();
    await on.start();
    const sent = on.held(ahead, async () => {
      on.aFieldTurnsPlain();
      await on.capture.prepareFrames(on.page).catch(() => undefined);
    });
    await expect(sent, `${String(ahead)} ms ahead`).rejects.toThrow('no clean inspection');
  }
});

it('never sends a native picture again once an element was a password or code field, for however short a time', async () => {
  // The shapes Chrome sends: a changed attribute, the inserted element itself, a shadow host’s own light children.
  const becomes: readonly [string, unknown][] = [
    ['DOM.attributeModified', { name: 'type', value: 'PASSWORD' }],
    ['DOM.attributeModified', { name: 'autocomplete', value: 'section-a one-time-code' }],
    ['DOM.childNodeInserted', { node: { nodeType: 1, attributes: ['id', 'x', 'type', 'password'] } }],
    [
      'DOM.childNodeInserted',
      { node: { nodeType: 1, shadowRoots: [{}], children: [{ attributes: ['autocomplete', 'new-password'] }] } },
    ],
  ];
  for (const [name, event] of becomes) {
    const on = screen();
    await on.start();
    on.emit(name, event);
    on.aFieldTurnsPlain();
    // No scan ever saw the field, yet every later picture is the guard's own.
    expect(on.capture.paintsOwnPixels(on.page), JSON.stringify(event)).toBe(true);
  }
  const plain = screen();
  await plain.start();
  plain.emit('DOM.attributeModified', { name: 'type', value: 'text' });
  plain.emit('DOM.childNodeInserted', { node: { nodeType: 1, attributes: ['type', 'button', 'title', 'password'] } });
  expect(plain.capture.paintsOwnPixels(plain.page)).toBe(false);
});
