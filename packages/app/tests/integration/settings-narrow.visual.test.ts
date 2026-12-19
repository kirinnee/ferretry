/**
 * SETTINGS ON A PAGE TOO NARROW FOR A LIST BESIDE THE PANEL (a 768 window) in a real browser over fake data: the drawer, the settings
 * list and the panel cannot all fit side by side (at 768 the panel was ~212px between two sidebars), so the list stands above the panel and the
 * panel is at least 480px wide on EVERY tab, with no sideways scroll, and the list is ONE compact grouped picker (every page reachable
 * by pointer and by keyboard, nothing sliced by a scroller).
 *
 * It is the settings PAGE's width that decides (B5-3), not the window's: at 884 (an unfolded Fold) and 1024 the list is BESIDE the panel.
 *
 * Set `FY_SETTINGS_NARROW_SHOTS_DIR` to keep `<viewport>-<scheme>-<tab>.png` (768 light and dark, three tabs).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SETTINGS_NARROW_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-settings-narrow-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/settings-shell-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the settings narrow scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});
const MIN_PANEL = 480;
const SIZES = [{ name: '768', width: 768, height: 1_024 }] as const;
/** Wider windows (an unfolded Fold, a tablet): the page has room, so the sidebar list stands beside the panel. */
const WIDE_SIZES = [
  { name: '884', width: 884, height: 1_104 },
  { name: '1024', width: 1_024, height: 768 },
] as const;
const SHOT_TABS = ['logins', 'agenda', 'connections'];

const open = async (width: number, height: number, scheme: 'light' | 'dark', path: string) => {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(`${origin}${path}?theme=studio-${scheme}`);
  await tab.waitForSelector('.fy-settings-page');
  return { tab, close: async () => await context.close() };
};

const measure = async (tab: Page) =>
  await tab.evaluate(() => {
    const width = (selector: string): number =>
      document.querySelector(selector)?.getBoundingClientRect().width ?? Number.NaN;
    const scrolls = (node: Element | null): boolean => node !== null && node.scrollWidth > node.clientWidth + 1;
    return {
      panel: width('.fy-settings-page'),
      drawer: width('.fy-drawer'),
      nav: width('.fy-settings-nav'),
      pageSideways: scrolls(document.documentElement),
      mainSideways: scrolls(document.querySelector('.fy-main')),
      scrollSideways: scrolls(document.querySelector('.fy-settings-body')),
      handle: (() => {
        const strip = document.querySelector('[data-resize-handle="settings-nav"]');
        return strip === null || getComputedStyle(strip).display === 'none' ? 'none' : 'drawn';
      })(),
    };
  });

type NavPage = { readonly href: string; readonly label: string };

/** The daemon's tabs (the list is not drawn at this width, but its links are in the document). */
const navPages = async (tab: Page): Promise<NavPage[]> =>
  await tab.evaluate(() =>
    [...document.querySelectorAll<HTMLAnchorElement>('.fy-settings-nav .fy-tab-group__tabs a.fy-tab')].map(link => ({
      href: link.getAttribute('href') ?? '',
      label: (link.textContent ?? '').trim(),
    })),
  );

/**
 * The way a person goes, with the filtering PROVED: type the page's name into the open list's search field, assert the field itself removed
 * the unrelated rows (fewer rows, none of an unrelated page's row left, the match still there), and only then pick the match. A locator
 * that filters by text on its own would pass even if the field filtered nothing, so the row counts are read BEFORE the pick.
 */
const filterThenPick = async (tab: Page, root: string, page: NavPage, how: 'click' | 'tap'): Promise<string[]> => {
  const failures: string[] = [];
  const rows = tab.locator(`${root} [role="option"]`);
  const before = await rows.allInnerTexts();
  await tab.locator(`${root} input[type="search"]`).fill(page.label);
  const query = page.label.toLowerCase();
  await tab.waitForFunction(
    ([selector, total]) => document.querySelectorAll(selector).length < total,
    [`${root} [role="option"]`, before.length] as const,
    { timeout: 5_000 },
  );
  const after = await rows.allInnerTexts();
  if (!after.some(text => text.toLowerCase().includes(query))) failures.push(`${page.label}: the match left the list`);
  // Every row left must contain what was typed (its label or its hint, both drawn in the row): a row that does not is one the field failed to remove.
  const stillThere = after.filter(text => !text.toLowerCase().includes(query));
  if (stillThere.length > 0)
    failures.push(
      `${page.label}: typing it left ${stillThere.length} unrelated rows (${after.length} of ${before.length}): ${stillThere.join(' | ')}`,
    );
  // The row that STARTS with the page's name: "Browser" must not pick "Keys in this browser", which merely contains it.
  const escaped = page.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = tab.locator(`${root} [role="option"]`, { hasText: new RegExp(`^\\s*${escaped}`) }).first();
  await (how === 'tap' ? match.tap() : match.click());
  return failures;
};

describe('Settings at a mid-width window', () => {
  for (const size of SIZES) {
    it(`${size.name}: the panel is at least ${MIN_PANEL}px wide on every tab, nothing scrolls sideways, every page is reachable from the picker`, async () => {
      const { tab, close } = await open(size.width, size.height, 'light', '/d/ws/settings');
      try {
        // r11 S3a: the picker is the app's own SelectBox, never the browser's select.
        expect(await tab.locator('.fy-settings-nav select').count()).toBe(0);
        // The shell's own pages (Look and feel, This device) are rows of the list like any tab.
        const pages = await navPages(tab);
        expect(pages.length).toBeGreaterThan(10);
        const picker = tab.locator('.fy-settings-picker__select');
        await picker.click();
        // Every page is a row of the open list, grouped under titled headings.
        expect(await tab.locator('[data-select-popover] [role="option"]').count()).toBe(pages.length);
        expect(await tab.locator('[data-select-popover] [role="group"]').count()).toBeGreaterThan(3);
        await tab.keyboard.press('Escape');
        const failures: string[] = [];
        for (const page of pages) {
          // The way a person goes: the picker above the panel, a word typed, the row picked.
          await picker.click();
          failures.push(...(await filterThenPick(tab, '[data-select-popover]', page, 'click')));
          await tab.waitForSelector('.fy-settings-page');
          await tab.waitForFunction(() => document.querySelector('[data-select-popover]') === null);
          const landed = new URL(tab.url()).pathname;
          if (landed !== page.href) failures.push(`${page.label}: went to ${landed}, not ${page.href}`);
          const href = page.href;
          const seen = await measure(tab);
          if (!(seen.panel >= MIN_PANEL)) failures.push(`${href}: panel ${seen.panel}px`);
          if (seen.pageSideways || seen.mainSideways || seen.scrollSideways) failures.push(`${href}: scrolls sideways`);
          expect(seen.handle).toBe('none');
        }
        expect(failures).toEqual([]);
      } finally {
        await close();
      }
    });

    it(`${size.name}: the list is ONE compact grouped picker above the panel: fully visible, no scroller slicing rows, current page shown`, async () => {
      const { tab, close } = await open(size.width, size.height, 'light', '/d/ws/settings/logins');
      try {
        const layout = await tab.evaluate(() => {
          const nav = document.querySelector('.fy-settings-nav') as HTMLElement;
          const page = document.querySelector('.fy-settings-page') as HTMLElement;
          const select = document.querySelector('.fy-settings-picker__select') as HTMLButtonElement;
          const box = select.getBoundingClientRect();
          // Anything in the list that scrolls inside itself is a window that can slice a row at its edge.
          const scrollers = [nav, ...nav.querySelectorAll<HTMLElement>('*')]
            .filter(el => {
              const style = getComputedStyle(el);
              return (
                el.getBoundingClientRect().height > 0 &&
                ['auto', 'scroll'].includes(style.overflowY) &&
                el.scrollHeight > el.clientHeight + 1
              );
            })
            .map(el => el.className);
          return {
            above: nav.getBoundingClientRect().bottom <= page.getBoundingClientRect().top + 1,
            navHeight: nav.getBoundingClientRect().height,
            selectInside: box.left >= 0 && box.right <= window.innerWidth && box.width > 150 && box.height >= 28,
            labelShown: (document.querySelector('.fy-settings-picker__label') as HTMLElement).offsetHeight > 0,
            shown: select.textContent?.trim(),
            isCombobox:
              select.getAttribute('role') === 'combobox' && document.querySelector('.fy-settings-nav select') === null,
            listDrawn: [...document.querySelectorAll('.fy-settings-block, .fy-settings-nav a.fy-tab')].filter(
              el => el.getBoundingClientRect().height > 0,
            ).length,
            scrollers,
          };
        });
        expect(layout.above).toBe(true);
        expect(layout.navHeight, 'a compact control, not a tall list').toBeLessThanOrEqual(110);
        expect(layout.selectInside).toBe(true);
        expect(layout.labelShown).toBe(true);
        expect(layout.shown).toBe('Logins');
        expect(layout.isCombobox).toBe(true);
        expect(layout.listDrawn, 'the sliceable list is not drawn at this width').toBe(0);
        expect(layout.scrollers, 'nothing in the list scrolls inside itself').toEqual([]);
        // Keyboard: Tab from the top lands on the picker (the list's links are not drawn, so not in the order twice).
        await tab
          .locator('a[href$="/settings/device"]')
          .focus({ timeout: 500 })
          .catch(() => undefined);
        await tab.locator('.fy-settings-picker__select').focus();
        expect(await tab.evaluate(() => document.activeElement?.className)).toContain('fy-settings-picker__select');
        // The keyboard changes the page: open, arrow to the next option, Enter, and the panel follows.
        const before = await tab.locator('.fy-settings-title').textContent();
        await tab.keyboard.press('ArrowDown');
        await tab.keyboard.press('ArrowDown');
        await tab.keyboard.press('Enter');
        await tab.waitForFunction(
          previous => document.querySelector('.fy-settings-title')?.textContent !== previous,
          before,
        );
      } finally {
        await close();
      }
    });
  }

  for (const size of WIDE_SIZES) {
    it(`${size.name}: the settings list is the sidebar BESIDE the panel (not the picker, not the phone stack)`, async () => {
      const { tab, close } = await open(size.width, size.height, 'light', '/d/ws/settings/logins');
      try {
        const seen = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          const nav = box('.fy-settings-nav');
          const page = box('.fy-settings-page');
          const picker = document.querySelector('.fy-settings-picker');
          return {
            beside: nav !== undefined && page !== undefined && nav.right <= page.left + 1 && nav.top < page.bottom,
            pickerDrawn: picker !== null && getComputedStyle(picker).display !== 'none',
            linksDrawn: [...document.querySelectorAll('.fy-settings-nav a.fy-tab')].filter(
              el => el.getBoundingClientRect().height > 0,
            ).length,
            panel: page?.width ?? Number.NaN,
            sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          };
        });
        expect(seen.beside).toBe(true);
        expect(seen.pickerDrawn).toBe(false);
        expect(seen.linksDrawn).toBeGreaterThan(5);
        expect(seen.panel).toBeGreaterThanOrEqual(340);
        expect(seen.sideways).toBe(false);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${size.name}-sidebar.png`) });
      } finally {
        await close();
      }
    });
  }

  for (const scheme of ['light', 'dark'] as const) {
    it(`768 ${scheme}: shots of three tabs`, async () => {
      for (const name of SHOT_TABS) {
        const { tab, close } = await open(768, 1_024, scheme, `/d/ws/settings/${name}`);
        try {
          const seen = await measure(tab);
          expect(seen.panel).toBeGreaterThanOrEqual(MIN_PANEL);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `768-${scheme}-${name}.png`) });
        } finally {
          await close();
        }
      }
    });
  }

  for (const scheme of ['light', 'dark'] as const) {
    it(`768 ${scheme}: the open picker is a popover under the button with the page rows grouped (mouse) and a centred dialog (touch)`, async () => {
      const mouse = await open(768, 1_024, scheme, '/d/ws/settings/logins');
      try {
        await mouse.tab.locator('.fy-settings-picker__select').click();
        const popover = await mouse.tab.evaluate(() => {
          const box = document.querySelector('[data-select-popover]')?.getBoundingClientRect();
          const trigger = document.querySelector('.fy-settings-picker__select')?.getBoundingClientRect();
          return box === undefined || trigger === undefined
            ? null
            : { gap: box.top - trigger.bottom, inside: box.right <= innerWidth };
        });
        expect(popover?.inside).toBe(true);
        expect(popover?.gap).toBeGreaterThanOrEqual(0);
        expect(popover?.gap).toBeLessThanOrEqual(12);
        await mouse.tab.waitForTimeout(600);
        if (shotsDir !== '') await mouse.tab.screenshot({ path: join(shotsDir, `768-${scheme}-picker-open.png`) });
      } finally {
        await mouse.close();
      }
      const context = await browser.newContext({
        viewport: { width: 768, height: 1_024 },
        colorScheme: scheme,
        hasTouch: true,
        isMobile: true,
      });
      try {
        const origin = server?.url.origin ?? '';
        const tab = await context.newPage();
        await tab.goto(`${origin}/d/ws/settings/logins?theme=studio-${scheme}`);
        await tab.waitForSelector('.fy-settings-picker__select');
        await tab.locator('.fy-settings-picker__select').tap();
        await tab.waitForSelector('[role="dialog"]');
        const centre = await tab.evaluate(() => {
          const box = (document.querySelector('[role="dialog"]') as HTMLElement).getBoundingClientRect();
          return {
            dx: Math.abs(box.left + box.width / 2 - innerWidth / 2),
            dy: Math.abs(box.top + box.height / 2 - innerHeight / 2),
            searchFocused: document.activeElement?.getAttribute('type') === 'search',
          };
        });
        expect(centre.dx).toBeLessThanOrEqual(8);
        expect(centre.dy).toBeLessThanOrEqual(8);
        expect(centre.searchFocused).toBe(true);
        await tab.waitForTimeout(600);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `768-${scheme}-picker-dialog.png`) });
        // Touch picks the way a mouse does: a word typed, the unrelated rows gone, the match tapped, the page followed.
        const pages = await navPages(tab);
        const target = pages.find(page => page.label === 'Agenda') ?? pages[1];
        expect(target, 'a page other than the open one to go to').toBeDefined();
        if (target === undefined) return;
        expect(await filterThenPick(tab, '[role="dialog"]', target, 'tap')).toEqual([]);
        await tab.waitForFunction(() => document.querySelector('[role="dialog"]') === null);
        expect(new URL(tab.url()).pathname).toBe(target.href);
      } finally {
        await context.close();
      }
    });
  }
});
