/** A wheel and a move with no button down pass over a page: they hold back no picture of a page without a secret field, and every other input does. */
import { describe, expect, it } from 'bun:test';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import type { BrowserInputEvent } from '../../../contract/wire/browser.ts';
import { BrowserCapture, LOOK_AGAIN_MS } from '../../../daemon/worker/capture/index.ts';
import { PASSING_RUN_MS, PassingRuns, passesOver } from '../../../daemon/worker/passing-input.ts';
import { LONE_TARGET, loneBrowser } from '../../support/lone-page.ts';

const alone = loneBrowser();

const mouse = (type: string, buttons?: number): BrowserInputEvent =>
  ({ kind: 'mouse', type, x: 1, y: 1, ...(buttons === undefined ? {} : { buttons }) }) as BrowserInputEvent;

describe('what passes over a page', () => {
  it('is a wheel and a move with no button down, and nothing that presses, drags or types', () => {
    expect([mouse('mouseWheel'), mouse('mouseMoved'), mouse('mouseMoved', 0)].every(passesOver)).toBe(true);
    const writes = [
      mouse('mouseMoved', 1),
      mouse('mousePressed', 1),
      mouse('mouseReleased', 0),
      { kind: 'key', type: 'keyDown', key: 'a' } as BrowserInputEvent,
      { kind: 'insertText', text: 'a' } as BrowserInputEvent,
    ];
    expect(writes.some(passesOver)).toBe(false);
  });

  it('is told to the cast once a run, for each page by itself', () => {
    const runs = new PassingRuns();
    expect([runs.begins('a', 0), runs.begins('a', 16), runs.begins('b', 20)]).toEqual([true, false, true]);
    expect(runs.begins('a', 16 + PASSING_RUN_MS)).toBe(false);
    expect(runs.begins('a', 17 + 2 * PASSING_RUN_MS)).toBe(true);
    runs.forget('a');
    expect(runs.begins('a', 18 + 2 * PASSING_RUN_MS)).toBe(true);
  });
});

function screen() {
  let now = 1_000_000;
  let looking: () => Promise<void> = async () => undefined;
  const heard = new Map<string, (event: unknown) => void>();
  const page = {} as Page;
  const session = {
    on: (name: string, listener: (event: unknown) => void) => heard.set(name, listener),
    send: async (method: string) => {
      if (method === 'Target.getTargetInfo') return LONE_TARGET;
      if (method !== 'DOM.performSearch') return {};
      await looking();
      return { searchId: 'one', resultCount: 0 };
    },
  } as unknown as CDPSession;
  const context = {
    pages: () => [page],
    on: () => undefined,
    newCDPSession: async () => session,
    browser: () => alone,
  } as unknown as BrowserContext;
  Object.assign(page, { context: () => context, frames: () => [], isClosed: () => false, on: () => undefined });
  const capture = new BrowserCapture(
    async () => session,
    async () => {
      throw new Error('a clean page is never composed');
    },
    work => work,
    () => now,
    async () => undefined,
  );
  /** An input that is on its way until it is let go. */
  const held = () => {
    let arrive: () => void = () => undefined;
    const work = async () =>
      await new Promise<void>(resolve => {
        arrive = resolve;
      });
    return { work, arrive: () => arrive() };
  };
  return {
    capture,
    page,
    held,
    later: (milliseconds: number) => {
      now += milliseconds;
    },
    /** Every look at the page takes as long as `work`. */
    whileLooking: (work: () => Promise<void>) => {
      looking = work;
    },
    frame: async () => {
      now += 50;
      return await capture.frame(page, 'pixels', now / 1000);
    },
    emit: (name: string, event: unknown) => heard.get(name)?.(event),
  };
}

describe('a picture of a page that has no secret field', () => {
  it('is sent while a scroll is on its way, and after it', async () => {
    const on = screen();
    await on.capture.prepareFrames(on.page);
    const wheel = on.held();
    const sent = on.capture.pass(on.page, wheel.work);
    expect(await on.frame()).toBe('pixels');
    wheel.arrive();
    await sent;
    expect(await on.frame()).toBe('pixels');
  });

  it('is withheld while a press or a key is on its way, and until a clean look after it', async () => {
    const on = screen();
    await on.capture.prepareFrames(on.page);
    const press = on.held();
    const sent = on.capture.write(on.page, press.work);
    await expect(on.frame()).rejects.toThrow('a renderer write is in flight');
    press.arrive();
    await sent;
    await expect(on.frame()).rejects.toThrow('no clean inspection');
    expect(await on.frame()).toBe('pixels');
  });

  it('is withheld when a field turns up during the scroll, as when it turns up by itself', async () => {
    const on = screen();
    await on.capture.prepareFrames(on.page);
    const wheel = on.held();
    const sent = on.capture.pass(on.page, wheel.work);
    on.emit('DOM.attributeModified', { name: 'type', value: 'text' });
    await expect(on.frame()).rejects.toThrow('no clean inspection');
    wheel.arrive();
    await sent;
  });

  it('is looked at before the first scroll, and again after a press, a new document or a field that changed; else a scroll costs no look', async () => {
    const on = screen();
    const looks: string[] = [];
    on.whileLooking(async () => {
      looks.push('look');
    });
    /** Whether it may be passed over, and whether it was looked at for that. */
    const passable = async () => [await on.capture.passable(on.page), looks.splice(0).length > 0];
    expect(await passable()).toEqual([true, true]);
    expect(await passable()).toEqual([true, false]);
    const doubts = [
      async () => await on.capture.write(on.page, async () => undefined),
      async () => on.emit('DOM.documentUpdated', {}),
      async () => on.emit('DOM.attributeModified', { name: 'autocomplete', value: 'off' }),
    ];
    for (const doubt of doubts) {
      await doubt();
      expect(await passable()).toEqual([true, true]);
      expect(await passable()).toEqual([true, false]);
    }
  });

  it('is not scrolled past when it cannot be looked at, or when a secret field came', async () => {
    const on = screen();
    let looks = 0;
    on.whileLooking(async () => {
      looks += 1;
      throw new Error('the page is gone');
    });
    // Not looked at again for every step of the scroll, only a second later
    for (let n = 0; n < 5; n += 1) expect(await on.capture.passable(on.page)).toBe(false);
    expect(looks).toBe(1);
    on.whileLooking(async () => undefined);
    on.later(LOOK_AGAIN_MS - 1);
    expect(await on.capture.passable(on.page)).toBe(false);
    on.later(1);
    expect(await on.capture.passable(on.page)).toBe(true);
    on.emit('DOM.childNodeInserted', { node: { nodeType: 1, attributes: [] } });
    await expect(on.frame()).rejects.toThrow('no clean inspection');
    on.emit('DOM.childNodeInserted', { node: { nodeType: 1, attributes: ['type', 'password'] } });
    expect(await on.capture.passable(on.page)).toBe(false);
  });

  it('does not hold the scroll back while it is taken, and holds a press', async () => {
    const on = screen();
    await on.capture.prepareFrames(on.page);
    const order: string[] = [];
    const [begun, done] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    on.whileLooking(async () => {
      begun.resolve();
      await done.promise;
    });
    const picture = on.frame().then(() => order.push('picture'));
    await begun.promise;
    const press = on.capture.write(on.page, async () => void order.push('press'));
    const scroll = on.capture.pass(on.page, async () => void order.push('scroll'));
    await scroll;
    expect(order).toEqual(['scroll']);
    done.resolve();
    await Promise.all([picture, press]);
    expect(order).toHaveLength(3);
  });
});
