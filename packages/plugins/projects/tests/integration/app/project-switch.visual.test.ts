/**
 * The project switch sheet and pins in a real browser: the project page's name opens a sheet on a phone and a dialog on a
 * desktop (search, Pinned, Recent, All, a pin on every row), and the Projects list leads with pinned cards. Fake daemon, no
 * network. Set `FY_PROJECT_SWITCH_SHOTS_DIR` to keep `<viewport>-<scheme>-<shot>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PROJECT_SWITCH_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-project-switch-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-switch-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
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

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
type Viewport = (typeof VIEWPORTS)[number];

const withTab = async (
  viewport: Viewport,
  scheme: 'light' | 'dark',
  run: (
    tab: Page,
    open: (query: string, ready: string) => Promise<void>,
    shot: (name: string) => Promise<void>,
  ) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: scheme,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  const open = async (query: string, ready: string): Promise<void> => {
    await tab.goto(`${origin}/?theme=studio-${scheme}&${query}`);
    await tab.waitForSelector(ready, { timeout: 15_000 });
    await tab.waitForTimeout(250);
  };
  const shot = async (name: string): Promise<void> => {
    if (shotsDir !== '')
      await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${name}.png`), fullPage: true });
  };
  try {
    await run(tab, open, shot);
  } finally {
    await context.close();
  }
};

const noSideways = async (tab: Page): Promise<void> => {
  const widths = await tab.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll, 'no sideways scroll').toBeLessThanOrEqual(widths.client);
};

const rowNames = (tab: Page): Promise<(string | null)[]> =>
  tab.locator('[data-switch-row]').evaluateAll(rows => rows.map(row => row.getAttribute('data-switch-row')));

const evenBottomItems = async (tab: Page): Promise<void> => {
  const items = tab.locator('.fy-nav--bottom .fy-nav__item');
  const widths = await items.evaluateAll(links => links.map(link => link.getBoundingClientRect().width));
  expect(widths).toHaveLength(4);
  expect(Math.max(...widths) - Math.min(...widths), 'all four destinations share the bar evenly').toBeLessThan(1);
  expect(await items.locator('.fy-nav__icon').count()).toBe(4);
  expect(await items.locator('.fy-nav__label').count()).toBe(4);
};

describe('Switch project and pins', () => {
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const) {
      const surface = viewport.phone ? 'sheet' : 'dialog';

      it(`the project's name opens a ${surface} with search, Pinned, Recent and All (${viewport.name}, ${scheme})`, () =>
        withTab(viewport, scheme, async (tab, open, shot) => {
          await open('view=project&projects=7&pinned=2', '[data-project-switch-open]');
          await shot('page');
          await tab.locator('[data-project-switch-open]').click();
          await tab.waitForSelector(`[data-project-switch="${surface}"]`);
          await tab.waitForTimeout(450); // the sheet's slide-in
          const sections = await tab
            .locator('[data-switch-section]')
            .evaluateAll(list => list.map(section => section.getAttribute('data-switch-section')));
          expect(sections).toEqual(['pinned', 'recent', 'all']);
          const heights = await tab
            .locator('[data-switch-row] button')
            .evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height));
          for (const height of heights)
            expect(height, 'a finger-sized target on a phone, the compact control on a desktop').toBeGreaterThanOrEqual(
              viewport.phone ? 43.5 : 28,
            );
          await noSideways(tab);
          await shot('sheet');

          await tab.locator('[data-switch-search]').fill('DOCS');
          expect(await rowNames(tab)).toEqual(['docs']);
          await shot('search');
          await tab.locator('[data-switch-search]').fill('');

          const before = await rowNames(tab);
          await tab.locator('[data-switch-row="infra"] [data-switch-pin]').click();
          const after = await rowNames(tab);
          expect(after[0], 'a new pin joins the top').toBe(before[0]);
          expect(await tab.locator('[data-switch-section="pinned"] [data-switch-row]').count()).toBe(3);
          await shot('pinned');
        }));

      it(`the Projects list leads with pinned cards, and a pin moves a card up (${viewport.name}, ${scheme})`, () =>
        withTab(viewport, scheme, async (tab, open, shot) => {
          await open('view=list&projects=6&pinned=1', '[data-project-card]');
          const names = (): Promise<(string | null)[]> =>
            tab
              .locator('[data-project-card]')
              .evaluateAll(cards => cards.map(card => card.getAttribute('data-project-card')));
          expect((await names())[0], 'the pinned project leads').toBe('design-system');
          const pin = tab.locator('[data-project-card="docs"] [data-project-pin]');
          expect((await pin.boundingBox())?.height ?? 0, 'the pin is a touch target').toBeGreaterThanOrEqual(
            viewport.phone ? 43.5 : 28,
          );
          await noSideways(tab);
          await shot('list');
          await pin.click();
          expect((await names()).slice(0, 2)).toEqual(['design-system', 'docs']);
          await noSideways(tab);
          await shot('list-pinned');
        }));

      it(`a 24-project ${surface} scrolls to its last row (${viewport.name}, ${scheme})`, () =>
        withTab(viewport, scheme, async (tab, open, shot) => {
          await open('view=project&projects=24', '[data-project-switch-open]');
          await tab.locator('[data-project-switch-open]').click();
          await tab.waitForSelector(`[data-project-switch="${surface}"]`);
          await tab.waitForTimeout(450);
          const list = tab.locator('[data-switch-list]');
          const sizes = await list.evaluate(element => ({
            client: element.clientHeight,
            scroll: element.scrollHeight,
          }));
          expect(sizes.scroll).toBeGreaterThan(sizes.client);
          expect(await tab.locator('[data-switch-row]').count()).toBe(24);
          const last = tab.locator('[data-switch-row]').last();
          await last.scrollIntoViewIfNeeded();
          const bounds = await list.boundingBox();
          const row = await last.boundingBox();
          expect(row?.y ?? -1).toBeGreaterThanOrEqual(bounds?.y ?? 0);
          expect((row?.y ?? 0) + (row?.height ?? 0)).toBeLessThanOrEqual((bounds?.y ?? 0) + (bounds?.height ?? 0) + 1);
          await noSideways(tab);
          await shot('long-last-row');
        }));

      if (viewport.phone)
        it(`pin and unpin update the real phone bottom bar (${scheme})`, () =>
          withTab(viewport, scheme, async (tab, open, shot) => {
            await open('view=nav&projects=7', '[data-project-switch-open]');
            const shortcuts = tab.locator('.fy-nav--bottom .fy-nav__shortcut');
            expect(await shortcuts.count()).toBe(0);
            await tab.locator('[data-project-switch-open]').click();
            await tab.locator('[data-switch-row="docs"] [data-switch-pin]').click();
            await tab
              .locator('[data-project-switch="sheet"]')
              .getByRole('button', { name: 'Close the project switcher', exact: true })
              .click();
            await tab.locator('[data-bottom-sheet="project-switch"]').waitFor({ state: 'detached' });
            await tab.waitForSelector('.fy-nav--bottom .fy-nav__shortcut');
            expect(await shortcuts.allTextContents()).toEqual(['docs']);
            expect(await shortcuts.first().getAttribute('href')).toContain('/d/ws/projects/');
            expect((await shortcuts.first().boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
            await evenBottomItems(tab);
            await noSideways(tab);
            await shot('phone-pinned-nav');
            await shortcuts.first().click();
            await tab.waitForSelector('[data-project-switch-open][aria-label="docs, switch project"]');
            await tab.locator('[data-project-switch-open]').click();
            await tab.locator('[data-switch-row="docs"] [data-switch-pin]').click();
            await tab
              .locator('[data-project-switch="sheet"]')
              .getByRole('button', { name: 'Close the project switcher', exact: true })
              .click();
            await tab.locator('[data-bottom-sheet="project-switch"]').waitFor({ state: 'detached' });
            expect(await shortcuts.count()).toBe(0);
            await noSideways(tab);
            await shot('phone-unpinned-nav');
          }));

      if (viewport.phone)
        it(`a long pinned name keeps equal phone-bar cells and truncates its label (${scheme})`, () =>
          withTab(viewport, scheme, async (tab, open, shot) => {
            await open('view=nav&projects=7', '[data-project-switch-open]');
            await tab.locator('[data-project-switch-open]').click();
            await tab.locator('[data-switch-row="a-project-with-a-rather-long-name"] [data-switch-pin]').click();
            await tab
              .locator('[data-project-switch="sheet"]')
              .getByRole('button', { name: 'Close the project switcher', exact: true })
              .click();
            await tab.locator('[data-bottom-sheet="project-switch"]').waitFor({ state: 'detached' });
            const shortcut = tab.locator('.fy-nav--bottom .fy-nav__shortcut');
            await shortcut.waitFor();
            expect(await shortcut.getAttribute('title')).toBe('a-project-with-a-rather-long-name');
            await evenBottomItems(tab);
            const label = await shortcut.locator('.fy-nav__label').evaluate(element => ({
              width: element.clientWidth,
              scroll: element.scrollWidth,
              overflow: getComputedStyle(element).textOverflow,
              rightInset: window.innerWidth - element.getBoundingClientRect().right,
            }));
            expect(label.scroll, 'the complete name is wider than its cell').toBeGreaterThan(label.width);
            expect(label.overflow).toBe('ellipsis');
            expect(label.rightInset, 'the truncated label stays clear of the screen edge').toBeGreaterThanOrEqual(8);
            await noSideways(tab);
            await shot('phone-long-pinned-nav');
          }));
    }
});
