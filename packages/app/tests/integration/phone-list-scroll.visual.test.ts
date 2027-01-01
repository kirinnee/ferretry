/**
 * THE FERRET LIST SCROLLS ON A PHONE (22 Dec 2026): `/d/ws/ferrets` at a phone's width with 45 fake ferrets, in a real browser over the
 * REAL app (`fixtures/mobile-scene.tsx`, `?crowd=40` adds the ferrets). The list was a scroll box with no height inside a plain block, so
 * it never scrolled and its `overscroll-behavior: contain` kept the wheel and the finger from the page: 1290 px out of reach.
 *
 * One real wheel at 390x844, 320x568, 390x500 (keyboard open) and 844x390 (on its side), one real touch drag (touch events, as the
 * screen sends them) at the first and the last of them, and a wheel in Paint: the last ferret comes on screen and "+ New ferret" stays in reach, nothing scrolls sideways.
 * With 5 ferrets the list needs no scrolling.
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser, CDPSession, Page } from 'playwright-core';
import { watchPageProblems } from '../support/browser/page-problems.ts';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

let browser: Browser;
let origin = '';
const sceneHost = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
});

beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

const open = async (width: number, path: string, height: number) => {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    colorScheme: 'light',
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  tab.setDefaultNavigationTimeout(45_000);
  const problems = watchPageProblems(tab);
  const joiner = path.includes('?') ? '&' : '?';
  await tab.goto(`${origin}${path}${joiner}theme=studio-light`);
  await tab.waitForSelector('[data-sbar-session]', { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
  return { tab, problems, close: async () => await context.close() };
};

const SIZES = [
  { width: 390, height: 844, name: 'a phone' },
  { width: 320, height: 568, name: 'a small phone' },
  { width: 390, height: 500, name: 'a phone with the keyboard open' },
  { width: 844, height: 390, name: 'a phone on its side' },
] as const;

const frames = (tab: Page): Promise<unknown> =>
  tab.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));

/** A finger: touch down low in the window, drag up in small steps, lift (what a screen sends). */
const swipe = async (cdp: CDPSession, x: number, y: number): Promise<void> => {
  const steps = Math.max(1, Math.min(20, Math.floor((y - 4) / 18)));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let step = 1; step <= steps; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 18 }] });
    await new Promise(done => setTimeout(done, 8));
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await new Promise(done => setTimeout(done, 40));
};

/** Where the list stands once it has come to rest: a drag may still be moving it for some frames after the finger has left. */
const listAtRest = (tab: Page): Promise<{ readonly top: number; readonly end: boolean }> =>
  tab.evaluate(async () => {
    const list = document.querySelector('.fy-sbar__list');
    if (list === null) throw new Error('no list on the page');
    const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done));
    let top = list.scrollTop;
    for (let still = 0, all = 0; still < 4 && all < 120; all += 1) {
      await frame();
      still = list.scrollTop === top ? still + 1 : 0;
      top = list.scrollTop;
    }
    return { top, end: top + list.clientHeight >= list.scrollHeight - 1 };
  });

/**
 * A finger as a person moves it: drag after drag until the list is at its end. How far ONE drag carries it differs (the browser keeps the first
 * pixels of each, and more on a busy machine), so the number of drags is no measure; a drag that moves nothing is, and it ends the walk there.
 */
const dragToEnd = async (tab: Page, cdp: CDPSession, x: number, y: number): Promise<void> => {
  let at = await listAtRest(tab);
  for (let drag = 0; drag < 14 && !at.end; drag += 1) {
    await swipe(cdp, x, y);
    const next = await listAtRest(tab);
    if (next.top <= at.top) return;
    at = next;
  }
};

/** The window at that size, the list back at the top, then real input over the rows and, where the page itself scrolls, over its foot. */
const reach = async (tab: Page, cdp: CDPSession | undefined, size: { width: number; height: number }) => {
  await tab.setViewportSize({ width: size.width, height: size.height });
  await tab.evaluate(() => {
    for (const node of document.querySelectorAll('.fy-sbar__list, .fy-main')) node.scrollTop = 0;
  });
  await frames(tab);
  const first = await tab.locator('[data-sbar-session]').first().boundingBox();
  const listBox = await tab.locator('.fy-sbar__list').first().boundingBox();
  if (first === null || listBox === null) throw new Error('no ferret row on screen');
  const x = first.x + first.width / 2;
  const input = async (y: number, times: number): Promise<void> => {
    for (let step = 0; step < times; step += 1) {
      if (cdp === undefined) await tab.mouse.wheel(0, 300);
      else await swipe(cdp, x, y);
    }
    await frames(tab);
  };
  // The list takes the input while it can; a finger starts near the foot of the list and drags up, a wheel sits on the first row.
  await tab.mouse.move(x, first.y + first.height / 2);
  if (cdp === undefined) await input(first.y + first.height / 2, 14);
  else await dragToEnd(tab, cdp, x, listBox.y + listBox.height - 24);
  // Where the window is too low for the list the page itself scrolls: input at the window's foot.
  await tab.mouse.move(x, size.height - 24);
  await input(size.height - 24, cdp === undefined ? 8 : 4);
  return await tab.evaluate(() => {
    const edge = (selector: string, which: 'first' | 'last') => {
      const all = [...document.querySelectorAll(selector)];
      const box = (which === 'first' ? all[0] : all.at(-1))?.getBoundingClientRect();
      return box === undefined ? null : { top: box.top, bottom: box.bottom };
    };
    const list = document.querySelector('.fy-sbar__list');
    return {
      window: window.innerHeight,
      last: edge('[data-sbar-session]', 'last'),
      button: edge('[data-ferret-new]', 'first'),
      listAtEnd: list === null ? null : list.scrollTop + list.clientHeight >= list.scrollHeight - 1,
      // What a red run needs to be read: where the list and the page stand.
      facts: {
        listTop: list?.scrollTop,
        listClient: list?.clientHeight,
        listScroll: list?.scrollHeight,
        mainTop: document.querySelector('.fy-main')?.scrollTop,
        mainClient: document.querySelector('.fy-main')?.clientHeight,
      },
      sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      rows: document.querySelectorAll('[data-sbar-session]').length,
    };
  });
};

const judge = (read: Awaited<ReturnType<typeof reach>>, size: { height: number }, where: string): void => {
  const facts = `${where}: ${JSON.stringify(read)}`;
  expect(read.rows, `the 45 ferrets are in the list (${facts})`).toBeGreaterThanOrEqual(40);
  expect(read.button, `the "+ New ferret" button is there (${facts})`).not.toBeNull();
  expect(read.button?.bottom ?? 9_999, `"+ New ferret" is on screen (${facts})`).toBeLessThanOrEqual(read.window + 1);
  expect(read.button?.top ?? -1, `"+ New ferret" is not above the screen (${facts})`).toBeGreaterThanOrEqual(0);
  expect(read.listAtEnd, `the rows scrolled to their end (${facts})`).toBe(true);
  if (size.height >= 560)
    expect(read.last?.bottom ?? 9_999, `the last ferret is on screen (${facts})`).toBeLessThanOrEqual(read.window + 1);
  expect(read.sideways, `nothing scrolls sideways (${facts})`).toBe(false);
};

describe('the ferret list scrolls on a phone page', () => {
  // One row per input and size, each on its own page: `reach` puts the window at that size and the list back at the top, so no row needs another's walk.
  // A finger is the slow input (a drag is 20 touch events): two sizes, the phone and the phone on its side; the wheel keeps all four.
  for (const how of ['wheel', 'finger'] as const)
    for (const size of how === 'wheel' ? SIZES : [SIZES[0], SIZES[3]])
      it.concurrent(`45 ferrets, a real ${how}: the last ferret and "+ New ferret" come on screen at ${size.name}`, async () => {
        const { tab, problems, close } = await open(390, '/d/ws/ferrets?crowd=40', 844);
        try {
          const cdp = how === 'finger' ? await tab.context().newCDPSession(tab) : undefined;
          judge(await reach(tab, cdp, size), size, `${size.name} ${size.width}x${size.height}`);
          expect(problems, 'the page threw or logged an error').toEqual([]);
        } finally {
          await close();
        }
      });

  it.concurrent('in Paint, a wheel at 390x844', async () => {
    const { tab, close } = await open(390, '/d/ws/ferrets?crowd=40&style=paint&palette=paint', 844);
    try {
      const size = SIZES[0];
      judge(await reach(tab, undefined, size), size, 'Paint wheel');
    } finally {
      await close();
    }
  });

  it.concurrent('with 5 ferrets the list needs no scrolling and "+ New ferret" is on screen at rest', async () => {
    const { tab, close } = await open(390, '/d/ws/ferrets', 844);
    try {
      const read = await tab.evaluate(() => {
        const button = document.querySelector('[data-ferret-new]')?.getBoundingClientRect();
        const list = document.querySelector('.fy-sbar__list');
        return {
          bottom: button?.bottom ?? 9_999,
          height: window.innerHeight,
          scrolls: list !== null && list.scrollHeight > list.clientHeight,
        };
      });
      expect(read.bottom, '"+ New ferret" is on screen').toBeLessThanOrEqual(read.height + 1);
      expect(read.scrolls, 'five rows fit').toBe(false);
    } finally {
      await close();
    }
  });
});
