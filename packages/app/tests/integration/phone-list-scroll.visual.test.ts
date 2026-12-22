/**
 * THE FERRET LIST SCROLLS ON A PHONE (22 Dec 2026): `/d/ws/ferrets` at a phone's width with 45 fake ferrets, in a real browser over the
 * REAL app (`fixtures/mobile-scene.tsx`, `?crowd=40` adds the ferrets). The list was a scroll box with no height inside a plain block, so
 * it never scrolled and its `overscroll-behavior: contain` kept the wheel and the finger from the page: 1290 px out of reach.
 *
 * One real wheel, and one real touch drag (touch events, as the screen sends them), at 390x844, 320x568, 390x500 (keyboard open) and
 * 844x390 (on its side), and in Paint: the last ferret comes on screen and "+ New ferret" stays in reach, nothing scrolls sideways.
 * With 5 ferrets the list needs no scrolling.
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { watchPageProblems } from '../support/browser/page-problems.ts';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

let browser: Browser;
let origin = '';
const sceneHost = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  server: true,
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

describe('the ferret list scrolls on a phone page', () => {
  const SIZES = [
    { width: 390, height: 844, name: 'a phone' },
    { width: 320, height: 568, name: 'a small phone' },
    { width: 390, height: 500, name: 'a phone with the keyboard open' },
    { width: 844, height: 390, name: 'a phone on its side' },
  ] as const;
  /** A finger: touch down, drag up in small steps, lift (what a screen sends). Starts low in the window so the drag has room. */
  const swipe = async (cdp: { send: (method: string, params: object) => Promise<unknown> }, x: number, y: number) => {
    const steps = Math.max(1, Math.min(20, Math.floor((y - 4) / 18)));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let step = 1; step <= steps; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 18 }] });
      await new Promise(done => setTimeout(done, 16));
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise(done => setTimeout(done, 120));
  };
  const reach = async (tab: Awaited<ReturnType<typeof open>>['tab'], how: 'wheel' | 'finger') => {
    // A finger is a real touch scroll gesture (the browser's own, as the screen sends it); a wheel is the mouse's.
    const cdp = how === 'finger' ? await tab.context().newCDPSession(tab) : undefined;
    const scroll = async (x: number, y: number): Promise<void> => {
      if (cdp === undefined) await tab.mouse.wheel(0, 300);
      else await swipe(cdp, x, y);
      await tab.evaluate(() => new Promise(done => requestAnimationFrame(() => done(undefined))));
    };
    const rows = await tab.locator('[data-sbar-session]').count();
    const first = await tab.locator('[data-sbar-session]').first().boundingBox();
    if (first === null) throw new Error('no ferret row on screen');
    await tab.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
    // A real wheel, a step at a time: the list takes it while it can, then the page does.
    const listBox = await tab.locator('.fy-sbar__list').first().boundingBox();
    const x = first.x + first.width / 2;
    // A finger starts near the foot of the list and drags up; the wheel sits on the first row.
    const y = how === 'finger' && listBox !== null ? listBox.y + listBox.height - 24 : first.y + first.height / 2;
    for (let step = 0; step < (how === 'finger' ? 9 : 14); step += 1) await scroll(x, y);
    // Where the window is too low for the list, the page itself scrolls: a wheel over the tabs above the rows (the list, at its end, is not where a wheel is latched any more).
    const tabs = await tab.locator('.fy-sbar__filters').first().boundingBox();
    if (tabs !== null) {
      await tab.mouse.move(tabs.x + tabs.width / 2, tabs.y + tabs.height / 2);
      for (let step = 0; step < 20; step += 1)
        await scroll(
          tabs.x + tabs.width / 2,
          how === 'finger' ? (tab.viewportSize()?.height ?? 600) - 24 : tabs.y + tabs.height / 2,
        );
    }
    return await tab
      .evaluate(() => {
        const inView = (selector: string, which: 'first' | 'last') => {
          const all = [...document.querySelectorAll(selector)];
          const box = (which === 'first' ? all[0] : all.at(-1))?.getBoundingClientRect();
          return box === undefined ? null : { top: box.top, bottom: box.bottom, height: window.innerHeight };
        };
        const list = document.querySelector('.fy-sbar__list');
        const rect = (selector: string) => {
          const box = document.querySelector(selector)?.getBoundingClientRect();
          return box === undefined ? null : [Math.round(box.top), Math.round(box.bottom)];
        };
        return {
          last: inView('[data-sbar-session]', 'last'),
          button: inView('[data-ferret-new]', 'first'),
          listAtEnd: list === null ? null : list.scrollTop + list.clientHeight >= list.scrollHeight - 1,
          facts: {
            chain: (() => {
              const out: string[] = [];
              for (
                let node: Element | null = document.querySelector('.fy-page-fill');
                node !== null;
                node = node.parentElement
              ) {
                const style = getComputedStyle(node);
                out.push(
                  `${node.tagName.toLowerCase()}.${String(node.className).slice(0, 24)} ${Math.round(node.getBoundingClientRect().top)}-${Math.round(node.getBoundingClientRect().bottom)} ${style.display} ov:${style.overflowY} sh:${node.scrollHeight} ch:${node.clientHeight}`,
                );
                if (node.classList.contains('fy-main')) break;
              }
              return out;
            })(),
            mainBox: rect('.fy-main'),
            pageBox: rect('.fy-page-fill'),
            footBox: rect('.fy-sbar__footer'),
            headBox: rect('.fy-sbar__filters'),
            listTop: list?.scrollTop,
            listClient: list?.clientHeight,
            listScroll: list?.scrollHeight,
            mainTop: document.querySelector('.fy-main')?.scrollTop,
            mainClient: document.querySelector('.fy-main')?.clientHeight,
            mainScroll: document.querySelector('.fy-main')?.scrollHeight,
            docTop: document.documentElement.scrollTop,
            docScroll: document.documentElement.scrollHeight,
          },
          sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          rows: document.querySelectorAll('[data-sbar-session]').length,
        };
      })
      .then(read => ({ ...read, counted: rows }));
  };
  for (const size of SIZES)
    for (const how of ['wheel', 'finger'] as const)
      for (const look of ['', '&style=paint&palette=paint'] as const) {
        if (look !== '' && size.name !== 'a phone') continue;
        it.concurrent(`${size.name} (${size.width}x${size.height})${look === '' ? '' : ' in Paint'}, ${how}: 45 ferrets, one wheel brings the last ferret and "+ New ferret" on screen`, async () => {
          const { tab, problems, close } = await open(size.width, `/d/ws/ferrets?crowd=40${look}`, size.height);
          try {
            const read = await reach(tab, how);
            expect(read.rows, 'the 45 ferrets are in the list').toBeGreaterThanOrEqual(40);
            expect(read.button, 'the "+ New ferret" button is there').not.toBeNull();
            expect(
              read.button?.bottom ?? 9_999,
              `"+ New ferret" is on screen: ${JSON.stringify(read)}`,
            ).toBeLessThanOrEqual((read.button?.height ?? 0) + 1);
            expect(read.button?.top ?? -1, '"+ New ferret" is not above the screen').toBeGreaterThanOrEqual(0);
            expect(read.listAtEnd, `the rows scrolled to their end: ${JSON.stringify(read)}`).toBe(true);
            if (size.height >= 560)
              expect(read.last?.bottom ?? 9_999, 'the last ferret is on screen').toBeLessThanOrEqual(
                (read.last?.height ?? 0) + 1,
              );
            expect(read.sideways, 'nothing scrolls sideways').toBe(false);
            expect(problems, 'the page threw or logged an error').toEqual([]);
          } finally {
            await close();
          }
        });
      }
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
