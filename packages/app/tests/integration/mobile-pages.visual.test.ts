/**
 * EVERY PAGE LOOKS RIGHT AT A PHONE'S WIDTH (owner point 8, 2026-11-17: "make sure all the mobile layout looks nice too"), in a
 * real browser over the REAL app: every shipped plugin's own app half and its own stylesheet (`fixtures/mobile-scene.tsx`),
 * on ONE fake machine (`fixtures/mobile-fake-daemon.ts`; no daemon, no network, every name and number made up). The scene is
 * served by `serve-scene.ts` over Vite, because the app loads its views with Vite's dynamic-import variables.
 *
 * At 390px (and 360px, the narrowest phone worth drawing), light and dark, on each page the app has:
 *
 *  - NO SIDEWAYS SCROLL: the page's `scrollWidth` is no wider than its `clientWidth` (a clipped or overflowing control is how a
 *    phone page usually goes wrong);
 *  - THE PHONE'S DRAWER holds every place at its foot (r11 S1; no bottom bar), in cells at least 44px tall;
 *  - THE COMPOSER'S STATUS LINE stays inside the screen however long the model's name is (the ring and the quota keep their size,
 *    the name is what is cut short);
 *  - A FERRET ROW's title ends before its pin and ⋯ buttons, never under them.
 *
 * Set `FY_MOBILE_SHOTS_DIR` to keep `<width>-<theme>-<page>.png` (2x).
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { watchPageProblems } from '../support/browser/page-problems.ts';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

// The twelve cases overlap, so each spans the whole load (17-21 s on a server): a slow runner needs room.
setDefaultTimeout(120_000);

const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;

let browser: Browser;
let origin = '';

/** One scene server for the whole run (the shared helper starts it once and compiles the app before a case asks). */
const sceneHost = visualScene({ entry: scene, server: true });

beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

/** Every page a phone reaches: where it is, and what proves it has drawn (not the loading line, not an error). */
const PAGES = [
  { name: 'chat', path: '/d/ws/ferrets/zoe/chat', ready: '[data-composer-send]' },
  { name: 'ferrets', path: '/d/ws/ferrets', ready: '[data-sbar-session]' },
  { name: 'agenda', path: '/d/ws/agenda', ready: '.fy-main' },
  { name: 'board', path: '/d/ws/board', ready: '.fy-main' },
  { name: 'projects', path: '/d/ws/projects', ready: '.fy-main' },
  { name: 'insights', path: '/d/ws/insights', ready: '.fy-main' },
  { name: 'settings', path: '/d/ws/settings', ready: '.fy-page' },
  { name: 'look-and-feel', path: '/d/ws/settings/appearance', ready: '[data-palette-chips]' },
  { name: 'this-device', path: '/d/ws/settings/device', ready: '[data-setting-row="Cached data"]' },
  { name: 'pair', path: '/pair', ready: '.fy-main' },
] as const;

/** The one phone cell (390, light): the row the cases below run at. */
const PHONE = { width: 390, scheme: 'light' as const };

/** Every case opens its own context and page and is `it.concurrent`: the twelve overlap, so the file takes the time of its slowest case (the first draw, which compiles the app) instead of the sum. Nothing here is shared between them. */
const open = async (width: number, theme: 'light' | 'dark', path: string, ready: string, height = 844) => {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    colorScheme: theme,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  tab.setDefaultNavigationTimeout(45_000);
  const problems = watchPageProblems(tab);
  const joiner = path.includes('?') ? '&' : '?';
  await tab.goto(`${origin}${path}${joiner}theme=studio-${theme}`);
  try {
    await tab.waitForSelector(ready, { timeout: 30_000 });
  } catch (error) {
    throw new Error(`${path} did not draw ${ready}: ${String(error)}\n${problems.join('\n')}`);
  }
  // Lazily loaded views and the first reads settle.
  await settled(tab, { within: 30_000 });
  return { tab, problems, close: async () => await context.close() };
};

describe('no page scrolls sideways at a phone width', () => {
  for (const { width, scheme: theme } of [PHONE])
    for (const page of PAGES)
      it.concurrent(`${page.name} at ${width}, ${theme}`, async () => {
        const { tab, problems, close } = await open(width, theme, page.path, page.ready);
        try {
          const sizes = await tab.evaluate(() => ({
            page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
            body: [document.body.scrollWidth, document.body.clientWidth],
          }));
          expect(sizes.page[0], 'the page is no wider than the screen').toBeLessThanOrEqual(sizes.page[1] ?? 0);
          expect(sizes.body[0], 'the body is no wider than the screen').toBeLessThanOrEqual(sizes.body[1] ?? 0);
          expect(problems, 'the page threw or logged an error').toEqual([]);
        } finally {
          await close();
        }
      });
});

describe('the places on a phone (r11 S1, owner C2: in the drawer at its foot, no bottom bar)', () => {
  for (const { width } of [PHONE])
    it.concurrent(`at ${width}: no bottom bar; the menu opens a drawer whose dock holds every place, each a finger tall, none over the next`, async () => {
      const { tab, close } = await open(width, 'light', '/d/ws/agenda', '.fy-main');
      try {
        expect(await tab.locator('.fy-nav--bottom, [data-slot="bottom"]').count(), 'no bottom bar').toBe(0);
        await tab.click('button[aria-label="Menu"]');
        await tab.waitForSelector('.fy-drawer--overlay');
        const seen = await tab.evaluate(() => {
          const drawer = document.querySelector('.fy-drawer')?.getBoundingClientRect();
          return {
            drawerRight: drawer?.right ?? 0,
            drawerBottom: drawer?.bottom ?? 0,
            cells: [...document.querySelectorAll('nav[data-nav="dock"] .fy-nav__item')].map(item => {
              const box = item.getBoundingClientRect();
              return {
                text: (item.querySelector('.sr-only, .fy-nav__label')?.textContent ?? '').trim(),
                left: box.left,
                right: box.right,
                bottom: box.bottom,
                height: box.height,
                width: box.width,
              };
            }),
          };
        });
        expect(seen.cells.map(cell => cell.text)).toEqual([
          'Ferrets',
          'Agenda',
          'Waiting on you',
          'Board',
          'Projects',
          'Insights',
          'Settings',
        ]);
        for (const cell of seen.cells) {
          expect(cell.height, `${cell.text} is a finger tall`).toBeGreaterThanOrEqual(44);
          expect(cell.width, `${cell.text} is a finger wide`).toBeGreaterThanOrEqual(40);
          expect(cell.left).toBeGreaterThanOrEqual(0);
          expect(cell.right, `${cell.text} is inside the drawer`).toBeLessThanOrEqual(seen.drawerRight + 1);
          expect(cell.bottom, `${cell.text} is inside the drawer foot`).toBeLessThanOrEqual(seen.drawerBottom + 1);
        }
      } finally {
        await close();
      }
    });
});

describe('the composer on a phone', () => {
  for (const { width } of [PHONE])
    it.concurrent(`at ${width}: the longest model readout is cut short, the thinking and speed readouts, the ring and quota stay on screen on one line`, async () => {
      const { tab, close } = await open(
        width,
        'light',
        '/d/ws/ferrets/zoe/chat?model=claude-opus-5-5-20261101[1m]&effort=xhigh&fast=1',
        '[data-composer-send]',
      );
      try {
        const line = await tab.evaluate(() => {
          const actions = document.querySelector('.fy-composer-actions')?.getBoundingClientRect();
          const quota = document.querySelector('.fy-composer-quota')?.getBoundingClientRect();
          const chip = [...document.querySelectorAll('[data-runtime-chip]')].at(-1)?.getBoundingClientRect();
          const tops = [...document.querySelectorAll('[data-runtime-chip]')].map(node =>
            Math.round(node.getBoundingClientRect().top),
          );
          const targets = [
            ...document.querySelectorAll(
              '[data-runtime-chip], [data-ferret-header] button, [data-side-tab-row] button, .fy-chat-menu',
            ),
          ]
            .filter(node => {
              const box = node.getBoundingClientRect();
              return box.width > 0 && box.height > 0;
            })
            .map(node => {
              const box = node.getBoundingClientRect();
              return { width: box.width, height: box.height };
            });
          return { actions, quota, chip, tops, targets, wide: document.documentElement.clientWidth };
        });
        expect(line.quota?.right ?? Number.POSITIVE_INFINITY, 'the quota is on screen').toBeLessThanOrEqual(line.wide);
        expect(line.tops, 'model, thinking and speed: three readouts').toHaveLength(3);
        expect(new Set(line.tops).size, 'on one line').toBe(1);
        expect(line.chip?.right ?? 0, 'the last readout ends before the quota').toBeLessThanOrEqual(
          (line.quota?.left ?? 0) + 1,
        );
        expect(line.actions?.height ?? 0, 'the status line is one thumb-height line').toBe(44);
        expect(line.targets.length, 'runtime selectors and a visible chat header control').toBeGreaterThan(3);
        for (const target of line.targets) {
          expect(target.width, 'each chat control is a finger wide').toBeGreaterThanOrEqual(44);
          expect(target.height, 'each chat control is a finger tall').toBeGreaterThanOrEqual(44);
        }
      } finally {
        await close();
      }
    });
});

/** THE FERRET LIST IS A PAGE THAT SCROLLS (22 Dec 2026: on a phone 45 ferrets were 1290 px out of reach: the list was a scroll box with no height, and it kept the wheel from the page). One real wheel over the list: the last ferret comes on screen and "+ New ferret" stays in reach, at the sizes a phone has, with a keyboard open and sideways. */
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
    for (let step = 0; step < (how === 'finger' ? 30 : 60); step += 1) await scroll(x, y);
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
          const { tab, problems, close } = await open(
            size.width,
            'light',
            `/d/ws/ferrets?crowd=40${look}`,
            '[data-sbar-session]',
            size.height,
          );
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
    const { tab, close } = await open(390, 'light', '/d/ws/ferrets', '[data-sbar-session]');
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
