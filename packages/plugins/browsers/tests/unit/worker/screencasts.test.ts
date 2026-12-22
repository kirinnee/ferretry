import { describe, expect, it } from 'bun:test';
import type { CDPSession, Page } from 'playwright-core';
import type { BrowserCapture } from '../../../daemon/worker/capture/index.ts';
import { Screencasts } from '../../../daemon/worker/screencasts.ts';

/** A tab whose first-frame scan can be held open, and whose Chrome session counts its listeners. */
function rig(options: { readonly refuseStart?: boolean } = {}) {
  const tab = { closed: false, broken: false };
  const sent: string[] = [];
  const listeners = new Set<unknown>();
  const session = {
    send: async (method: string) => {
      sent.push(method);
      if (method === 'Page.startScreencast' && options.refuseStart === true) throw new Error('Target closed');
    },
    on: (_: string, listener: unknown) => void listeners.add(listener),
    off: (_: string, listener: unknown) => void listeners.delete(listener),
  } as unknown as CDPSession;
  const scans: Array<() => void> = [];
  const ended: Page[] = [];
  const capture = {
    write: async (_: Page, work: () => Promise<void>) => await work(),
    prepareFrames: async () => await new Promise<void>(resolve => scans.push(resolve)),
    paintsOwnPixels: () => false,
    framesEnded: (page: Page) => void ended.push(page),
  } as unknown as BrowserCapture;
  const casts = new Screencasts({
    now: () => 0,
    timers: { set: () => 0, clear: () => undefined },
    capture,
    id: () => 'page-1',
    session: async () => session,
    viewport: () => ({ width: 390, height: 700 }),
    applyViewport: async () => {
      if (tab.broken) throw new Error('the page cannot be resized');
    },
    queue: async (_, work) => await work(),
    send: () => undefined,
  });
  const page = { isClosed: () => tab.closed } as unknown as Page;
  const scanning = async (count: number) => {
    for (let n = 0; n < 50 && scans.length < count; n += 1) await Promise.resolve();
    expect(scans).toHaveLength(count);
  };
  return { casts, page, tab, scans, scanning, listeners, sent, ended };
}

const VIEWPORT = { width: 390, height: 700 };

describe('Screencasts', () => {
  it('registers nothing for a tab that closed while its cast was prepared', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act: the close handler stops a cast that does not exist yet
    r.tab.closed = true;
    await r.casts.stop('page-1');
    r.scans[0]?.();
    // Assert
    await expect(starting).rejects.toThrow('The page closed before its picture started.');
    expect(r.ended).toEqual([r.page]);
    expect(r.casts.has('page-1')).toBe(false);
    expect(r.listeners.size).toBe(0);
    expect(r.sent).not.toContain('Page.startScreencast');
  });

  it('registers nothing for a start that was stopped while it was prepared', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act
    await r.casts.stop('page-1');
    r.scans[0]?.();
    await starting;
    // Assert
    expect(r.casts.has('page-1')).toBe(false);
    expect(r.listeners.size).toBe(0);
    expect(r.ended).toEqual([r.page]);
  });

  it('lets the guard sleep when a restart fails before its first scan', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    r.scans[0]?.();
    await starting;
    // Act
    r.tab.broken = true;
    const again = r.casts.start(r.page, VIEWPORT);
    // Assert
    await expect(again).rejects.toThrow('the page cannot be resized');
    expect(r.casts.has('page-1')).toBe(false);
    expect(r.ended).toEqual([r.page]);
  });

  it('keeps the guard awake for a newer start when the one it replaced ends without a cast', async () => {
    // Arrange
    const r = rig();
    const first = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    const second = r.casts.start(r.page, VIEWPORT);
    await r.scanning(2);
    // Act
    r.scans[0]?.();
    await first;
    // Assert
    expect(r.ended).toEqual([]);
    r.scans[1]?.();
    await second;
    expect(r.casts.has('page-1')).toBe(true);
    expect(r.ended).toEqual([]);
  });

  it('takes the cast back when Chrome refuses to start it', async () => {
    // Arrange
    const r = rig({ refuseStart: true });
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act
    r.scans[0]?.();
    // Assert
    await expect(starting).rejects.toThrow('Target closed');
    expect(r.casts.has('page-1')).toBe(false);
    expect(r.listeners.size).toBe(0);
    expect(r.ended).toEqual([r.page]);
  });

  it('keeps one listener for a cast that started', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act
    r.scans[0]?.();
    await starting;
    // Assert
    expect(r.casts.has('page-1')).toBe(true);
    expect(r.listeners.size).toBe(1);
    expect(r.ended).toEqual([]);
  });

  it('tells the guard that nobody watches the page once its cast is stopped', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    r.scans[0]?.();
    await starting;
    // Act
    await r.casts.stop('page-1');
    // Assert
    expect(r.ended).toEqual([r.page]);
  });

  it('keeps the guard awake through a restart: a resize or a second viewer is not the last one leaving', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    r.scans[0]?.();
    await starting;
    // Act
    const again = r.casts.start(r.page, VIEWPORT);
    await r.scanning(2);
    r.scans[1]?.();
    await again;
    // Assert
    expect(r.ended).toEqual([]);
    expect(r.listeners.size).toBe(1);
  });
});
