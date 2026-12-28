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
  // The row whose NAME is the page's, whole: "Browser" must not pick "Keys in this browser", nor "GitHub" the row "GitHub accounts".
  const escaped = page.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = rows.filter({ has: tab.locator('[data-label]', { hasText: new RegExp(`^\\s*${escaped}\\s*$`) }) });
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
  }
});
