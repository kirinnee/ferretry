/**
 * THE UNIFIED TAB BAR in a real browser over the fake machine (`fixtures/ferret-scene-styled.tsx`): one thin bar (a row, or a rail
 * when this device chose it) with a status mark on every tab but Chat, no second tab list anywhere, no margin around the workspace
 * while the side column is closed, and a "+" menu that lists every panel at once and scrolls on a phone.
 *
 * 390 and 1280, light and dark, horizontal and vertical, with 0 / 3 / 8 tabs open. Set `FY_UNIFIED_TABS_SHOTS_DIR` to keep
 * `<width>-<mode>-<orientation>-<tabs>.png` (fake data only).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneServerCommand, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(90_000);

const shotsDir = process.env.FY_UNIFIED_TABS_SHOTS_DIR ?? '';
const scene = new URL('./fixtures/ferret-scene-styled.tsx', import.meta.url).pathname;
let browser: Browser;
let origin = '';
let child: { kill: () => void } | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  const spawned = Bun.spawn(sceneServerCommand(scene), { stderr: 'inherit', stdout: 'pipe' });
  child = spawned;
  const reader = (spawned.stdout as ReadableStream<Uint8Array>).getReader();
  const first = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the scene server did not start')), 120_000)),
  ]);
  origin = (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 300_000);

afterAll(() => child?.kill());

const SIZES = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
type Size = (typeof SIZES)[number];
const MODES = ['light', 'dark'] as const;
type Mode = (typeof MODES)[number];
/** Every size x scheme row; `cells` runs one phone-light and one desktop-dark of them (all under FY_VISUAL_GRID=full). */
const GRID = cells(SIZES.flatMap(size => MODES.map(mode => ({ size, mode, width: size.width }))));
const DESK_MODES = GRID.filter(row => !row.size.phone).map(row => row.mode);
type Orientation = 'horizontal' | 'vertical';
/** Tabs open besides Chat: none, 3 (two shells and a page) or 8 (four shells and four pages). */
const COUNTS = [
  { tabs: 0, query: 'instances=none' },
  { tabs: 3, query: 'instances=1&terms=2&pages=1' },
  { tabs: 8, query: 'instances=1&terms=4&pages=4' },
] as const;

const rowOf = '[data-side-tab-row]';
const TOGGLE_SHOWN = '[data-side-toggle]:visible';
const ASIDE = '[data-ferret-side]';

/** Chat, then `tabs` shells and pages; beside the chat the Console opens on its own too. */
const open = async (size: Size, mode: Mode, orientation: Orientation, query: string, tabs = 0) => {
  const expected = (size.phone ? 1 : 2) + tabs;
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    colorScheme: mode,
    deviceScaleFactor: 1,
    hasTouch: size.phone,
    isMobile: size.phone,
  });
  await context.addInitScript(`localStorage.setItem('fy:app:tab-orientation', '${orientation}')`);
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  tab.on('console', message => message.type() === 'error' && problems.push(message.text()));
  await tab.goto(`${origin}/d/ws/ferrets/zoe/chat?theme=studio-${mode}&agenda=off&asks=0&${query}`);
  try {
    await tab.waitForSelector(size.phone ? '[data-phone-chip]' : TOGGLE_SHOWN, { timeout: 30_000 });
  } catch (error) {
    throw new Error(
      `the scene did not draw: ${String(error)}\n${problems.join('\n')}\n${(await tab.locator('body').innerText()).slice(0, 400)}`,
    );
  }
  if (!size.phone) {
    await tab.locator(TOGGLE_SHOWN).click();
    await tab.waitForSelector(`${ASIDE} [role="tab"]`);
  }
  await tab.waitForFunction(() => document.querySelector('[data-loading]') === null, undefined, { timeout: 20_000 });
  // The shells and pages list themselves from the fake daemon a moment after the column opens.
  try {
    await tab.waitForFunction(
      ({ row, expected }) => document.querySelectorAll(`${row} [role="tab"]`).length >= expected,
      { row: rowOf, expected },
      { timeout: 20_000 },
    );
  } catch (error) {
    const seen = await tab.locator(`${rowOf} [role="tab"]`).allInnerTexts();
    throw new Error(`expected ${expected} tabs, saw [${seen.join(' | ')}]: ${String(error)}`);
  }
  await settled(tab);
  return { tab, close: async () => await context.close() };
};

const clippedText = async (tab: Page, scope: string): Promise<string[]> =>
  await tab.evaluate(query => {
    const root = document.querySelector(query);
    if (root === null) throw new Error(`nothing matches ${query}`);
    const cut: string[] = [];
    for (const element of root.querySelectorAll<HTMLElement>('*')) {
      const style = getComputedStyle(element);
      if (style.display === 'none' || element.clientWidth === 0) continue;
      if (
        !(style.overflowX === 'hidden' || style.overflowX === 'clip') ||
        element.scrollWidth <= element.clientWidth + 1
      )
        continue;
      if (style.textOverflow === 'ellipsis' || (element.textContent ?? '').trim() === '') continue;
      if (element.closest('canvas, .xterm, [data-terminal-surface], .sr-only') !== null) continue;
      cut.push(`${element.tagName.toLowerCase()}.${element.className}`);
    }
    return cut;
  }, scope);

for (const { size, mode } of GRID)
  for (const orientation of ['horizontal', 'vertical'] as const)
    for (const count of COUNTS) {
      const name = `${size.name}-${mode}-${orientation}-${count.tabs}`;
      // A phone always draws the row, so its "vertical" case proves that the setting is ignored there.
      const rail = orientation === 'vertical' && !size.phone;
      it(`${name}: one ${rail ? 'rail' : 'thin row'}, a status on every tab but Chat, nothing clipped`, async () => {
        const { tab, close } = await open(size, mode, orientation, count.query, count.tabs);
        try {
          const facts = await tab.evaluate(
            ({ row, aside }) => {
              const bar = document.querySelector(row) as HTMLElement;
              const box = bar.getBoundingClientRect();
              const chips = Array.from(bar.querySelectorAll('[data-phone-chip]'));
              return {
                orientation: bar.getAttribute('data-tab-orientation'),
                height: box.height,
                width: box.width,
                tabs: chips.length - 1,
                chatMarks: bar.querySelectorAll('[data-phone-chip="chat"] [data-tab-status]').length,
                marks: bar.querySelectorAll('[role="tab"]:not([data-phone-chip="chat"]) [data-tab-status]').length,
                innerLists: document.querySelectorAll(
                  '[data-browser-trigger="pages"], [aria-label="Chrome pages"], [aria-label="Open shell terminals"]',
                ).length,
                pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
                hasAside: document.querySelector(aside) !== null,
              };
            },
            { row: rowOf, aside: ASIDE },
          );
          expect(facts.orientation).toBe(rail ? 'vertical' : 'horizontal');
          expect(facts.chatMarks, 'Chat carries no status').toBe(0);
          expect(facts.marks, 'every other tab carries one').toBe(facts.tabs);
          expect(facts.innerLists, 'no surface keeps a tab list of its own').toBe(0);
          expect(facts.pageOverflow, 'no sideways page scroll').toBeLessThanOrEqual(0);
          if (!rail) expect(facts.height, 'a thin bar: the 24px target floor and its rule').toBeLessThanOrEqual(26);
          else expect(facts.width, 'a slim rail').toBeLessThanOrEqual(168);
          expect(await clippedText(tab, rowOf), 'no clipped text in the bar').toEqual([]);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}.png`) });
        } finally {
          await close();
        }
      });
    }

describe('no outer margin while the side column is closed', () => {
  for (const mode of DESK_MODES)
    it(`1280-${mode}: the chat runs edge to edge`, async () => {
      const context = await browser.newContext({ viewport: { width: 1_280, height: 800 }, colorScheme: mode });
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      try {
        await tab.goto(
          `${origin}/d/ws/ferrets/zoe/chat?theme=studio-${mode}&agenda=off&asks=0&instances=1&terms=2&pages=1`,
        );
        await tab.waitForSelector(TOGGLE_SHOWN, { timeout: 30_000 });
        await settled(tab);
        const box = await tab.evaluate(() => {
          const row = document.querySelector('.fy-ferret-row') as HTMLElement;
          const chat = row.firstElementChild as HTMLElement;
          const main = document.querySelector('main') as HTMLElement;
          const r = chat.getBoundingClientRect();
          const gap = (query: string): string => {
            const style = getComputedStyle(document.querySelector(query) as HTMLElement);
            return `${style.padding.split(' ').every(side => side === '0px') ? '0px' : style.padding}|${style.margin.split(' ').every(side => side === '0px') ? '0px' : style.margin}`;
          };
          const gaps = { main: gap('main'), frame: gap('.fy-ferret-frame'), row: gap('.fy-ferret-row') };
          const surface = document.querySelector('.kt-chat-surface') as HTMLElement;
          const capped = [surface, ...surface.querySelectorAll<HTMLElement>('*')].filter(node => {
            const cap = getComputedStyle(node).maxWidth;
            return cap === '720px' || cap === '1200px';
          }).length;
          return {
            gaps,
            capped,
            side: Math.round(r.left),
            chatRight: r.right,
            rowRight: row.getBoundingClientRect().right,
            mainRight: main.getBoundingClientRect().right,
            innerWidth,
          };
        });
        expect(box.gaps, 'the page, frame and row add no margin or padding of their own').toEqual({
          main: '0px|0px',
          frame: '0px|0px',
          row: '0px|0px',
        });
        expect(box.capped, 'with no side panel the chat is not held to a 720px or 1200px column by default').toBe(0);
        expect(box.chatRight, 'the chat reaches the row edge').toBeCloseTo(box.rowRight, 0);
        expect(box.rowRight, 'the row reaches the window edge').toBeCloseTo(box.innerWidth, 0);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `1280-${mode}-column-closed.png`) });
      } finally {
        await context.close();
      }
    });
});

describe('a page’s own icon, or the globe with its reason', () => {
  for (const mode of DESK_MODES)
    it(`1280-${mode}: the page that has an icon draws it, one that names none draws a globe, a too-large one says why`, async () => {
      const { tab, close } = await open(
        SIZES[0] as (typeof SIZES)[number],
        mode,
        'horizontal',
        'instances=1&terms=1&pages=3',
        4,
      );
      try {
        const tabs = await tab.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-side-tab-row] [role="tab"]')].map(node => ({
            text: node.textContent?.trim() ?? '',
            icon: node.querySelector('[data-tab-favicon]') !== null,
            glyph: node.querySelector('[data-tab-glyph]')?.getAttribute('data-tab-glyph') ?? null,
            tip: node.getAttribute('title') ?? '',
            height: Math.round(node.getBoundingClientRect().height),
          })),
        );
        const named = (title: string) => tabs.find(item => item.text.startsWith(title));
        expect(named('Invoice 88')?.icon, 'the page with an icon draws it').toBe(true);
        expect(named('Grafana: latency')?.icon, 'a page with none draws the globe').toBe(false);
        expect(named('Grafana: latency')?.glyph).toBe('browser');
        expect(named('Claims queue')?.icon).toBe(false);
        expect(named('Claims queue')?.tip, 'and the tooltip says why').toContain('page icon not shown: over 8 KiB');
        for (const item of tabs) expect(item.height, 'an icon does not thicken the bar').toBeLessThanOrEqual(26);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `1280-${mode}-favicons.png`) });
      } finally {
        await close();
      }
    });
});

describe('the + menu', () => {
  for (const { size, mode } of GRID)
    it(`${size.name}-${mode}: every panel at once, no "More panels", scrolls inside the screen, filters`, async () => {
      const { tab, close } = await open(size, mode, 'horizontal', 'instances=1&terms=2&pages=1');
      try {
        await tab.click('[data-phone-new-tab]');
        await tab.waitForSelector('[role="menu"]');
        const items = (await tab.getByRole('menuitem').allInnerTexts()).map(text => text.trim());
        expect(items.length).toBeGreaterThan(10);
        expect(items).toEqual(
          expect.arrayContaining(['New terminal', 'New page', 'Files', 'Queue', 'Warden', 'MCP', 'Insights']),
        );
        expect(items).not.toContain('More panels…');
        const menu = await tab.locator('[role="menu"]').boundingBox();
        expect(menu?.y ?? -1).toBeGreaterThanOrEqual(0);
        expect((menu?.y ?? 0) + (menu?.height ?? 0), 'inside the screen').toBeLessThanOrEqual(size.height);
        expect(await tab.locator('[data-menu-heading]').count(), 'grouped under headings').toBeGreaterThan(1);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${size.name}-${mode}-plus-menu.png`) });
        await tab.locator('[data-menu-filter]').fill('war');
        expect((await tab.getByRole('menuitem').allInnerTexts()).map(text => text.trim())).toEqual(['Warden']);
        await tab.keyboard.press('Enter');
        await tab.waitForSelector('[role="menu"]', { state: 'detached' });
        expect(await tab.locator('[role="tab"][aria-selected="true"]').innerText()).toContain('Warden');
      } finally {
        await close();
      }
    });
});
