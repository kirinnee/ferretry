/**
 * THE PACK TAB IN THE REAL FERRET WORKSPACE (`fixtures/pack-workspace-scene.tsx`: the shell's own `FerretWorkspace`, column, tab row
 * and Expand button, over Pack's real panel and stylesheet and invented data), in a real browser, light and dark:
 *
 *   - at the column's default 400 px the Pack is the indented list (the tree needs 560);
 *   - at 720 px (the column's widest, with the chat's 420 kept) it is the tree, the feed and log BELOW it;
 *   - EXPANDED (a button in the column's tab row) it takes the whole row and draws the 900 px desktop layout, while the chat stays
 *     mounted behind it with its draft and its place, and Esc or the button goes back;
 *   - on a 390 px phone the column is a chip row: no Expand button, a list, nothing scrolls sideways.
 *
 * Set `FY_PACK_VIEW_SHOTS_DIR` to keep `workspace-<width>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PACK_VIEW_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-pack-workspace-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/pack-workspace-scene.tsx'],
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
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const SCHEMES = ['light', 'dark'] as const;
type Page = Awaited<ReturnType<typeof open>>['tab'];

const open = async (scheme: (typeof SCHEMES)[number], width: number, side: number | undefined) => {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 800 },
    colorScheme: scheme,
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    isMobile: phone,
  });
  const tab = await context.newPage();
  const errors: string[] = [];
  tab.on('pageerror', error => errors.push(error.message));
  await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${scheme}${side === undefined ? '' : `&side=${side}`}`);
  await tab.waitForSelector('[data-scene-ready]');
  await tab.evaluate(() => (window as unknown as { __pack: { open: () => void } }).__pack.open());
  await tab.waitForSelector('[data-pack-panel]');
  await tab.waitForSelector('[data-pack-summary]');
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return { context, tab, errors };
};

const layout = async (tab: Page): Promise<string | null> =>
  await tab.locator('[data-pack-panel]').getAttribute('data-layout');
const sideways = async (tab: Page): Promise<number> =>
  await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const shoot = async (tab: Page, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, name) });
};
const columnWidth = async (tab: Page): Promise<number> =>
  Math.round((await tab.locator('[data-ferret-side]').boundingBox())?.width ?? 0);

describe('Pack in the real ferret workspace at 1280', () => {
  for (const scheme of SCHEMES) {
    it(`at the column's default 400 px it is the list (${scheme})`, async () => {
      const { context, tab, errors } = await open(scheme, 1_280, undefined);
      try {
        expect(await columnWidth(tab)).toBe(400);
        expect(await layout(tab)).toBe('narrow');
        expect(await tab.locator('[data-pack-list]').count()).toBe(1);
        expect(await tab.locator('[data-pack-canvas]').count()).toBe(0);
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        expect(await tab.locator('[data-side-expand]').getAttribute('aria-label')).toBe('Expand');
        await shoot(tab, `workspace-1280-${scheme}-400.png`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

    it(`at the column's widest, 720 px, it is the tree with the feed and the log below (${scheme})`, async () => {
      const { context, tab } = await open(scheme, 1_280, 720);
      try {
        expect(await columnWidth(tab)).toBe(720);
        expect(await layout(tab)).toBe('mid');
        expect(await tab.locator('[data-pack-canvas]').count()).toBe(1);
        const placed = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          return { canvas: box('[data-pack-canvas]'), feed: box('.fy-pk-sec-feed'), log: box('.fy-pk-sec-log') };
        });
        expect(placed.feed?.top ?? 0).toBeGreaterThanOrEqual((placed.canvas?.bottom ?? 0) - 1);
        expect(placed.log?.top ?? 0).toBeGreaterThanOrEqual((placed.feed?.top ?? 0) - 1);
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        await shoot(tab, `workspace-1280-${scheme}-720.png`);
      } finally {
        await context.close();
      }
    });

    it(`EXPANDED it takes the whole row and draws the desktop layout; the chat keeps its draft and place; Esc and the button go back (${scheme})`, async () => {
      const { context, tab } = await open(scheme, 1_280, undefined);
      try {
        // A draft in the composer and a scrolled transcript, before the chat is hidden.
        await tab.locator('[data-draft]').fill('half a sentence the reader has not sent');
        await tab.locator('[data-transcript]').evaluate(node => {
          node.scrollTop = 420;
        });
        const place = await tab.locator('[data-transcript]').evaluate(node => node.scrollTop);
        expect(place).toBeGreaterThan(0);
        await tab.locator('[data-side-expand]').click();
        await tab.waitForFunction(
          () => document.querySelector('[data-pack-panel]')?.getAttribute('data-layout') === 'wide',
        );
        expect(await tab.locator('[data-chat]').evaluate(node => getComputedStyle(node).display)).toBe('none');
        expect(await tab.locator('[data-chat]').count()).toBe(1);
        expect(await tab.locator('[data-side-expand]').getAttribute('aria-label')).toBe('Back to chat');
        const row = await tab.locator('.fy-ferret-row').boundingBox();
        const column = await tab.locator('[data-ferret-side]').boundingBox();
        expect(Math.round(column?.width ?? 0)).toBe(Math.round(row?.width ?? -1));
        expect(await tab.locator('[data-pack-canvas]').count()).toBe(1);
        const beside = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          return { main: box('.fy-pk-main'), side: box('.fy-pk-side') };
        });
        expect(beside.side?.left ?? 0).toBeGreaterThanOrEqual((beside.main?.right ?? 0) - 1);
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        await shoot(tab, `workspace-1280-${scheme}-expanded.png`);
        // Esc goes back.
        await tab.locator('[data-pack-canvas]').focus();
        await tab.keyboard.press('Escape');
        await tab.waitForFunction(
          () =>
            document.querySelector('[data-chat]') !== null &&
            getComputedStyle(document.querySelector('[data-chat]') as Element).display !== 'none',
        );
        expect(await tab.locator('[data-draft]').inputValue()).toBe('half a sentence the reader has not sent');
        expect(await tab.locator('[data-transcript]').evaluate(node => node.scrollTop)).toBe(place);
        // The same button goes back too.
        await tab.locator('[data-side-expand]').click();
        await tab.locator('[data-side-expand]').click();
        expect(await tab.locator('[data-side-expand]').getAttribute('aria-label')).toBe('Expand');
        expect(await tab.locator('[data-draft]').inputValue()).toBe('half a sentence the reader has not sent');
        expect(await columnWidth(tab)).toBe(400);
      } finally {
        await context.close();
      }
    });
  }

  it('Open chat for this same ferret takes the column back to the chat', async () => {
    const { context, tab } = await open('light', 1_280, undefined);
    try {
      await tab.locator('[data-side-expand]').click();
      await tab.waitForFunction(
        () => document.querySelector('[data-pack-panel]')?.getAttribute('data-layout') === 'wide',
      );
      await tab.locator('[data-pack-node="f-mara"]').click();
      await tab.waitForFunction(
        () => getComputedStyle(document.querySelector('[data-chat]') as Element).display !== 'none',
      );
      expect(await tab.locator('[data-side-expand]').getAttribute('aria-label')).toBe('Expand');
    } finally {
      await context.close();
    }
  });
});

describe('Pack in the real ferret workspace on a 390 px phone', () => {
  for (const scheme of SCHEMES)
    it(`is the list in the chip row's own screen, with no Expand button and nothing sideways (${scheme})`, async () => {
      const { context, tab } = await open(scheme, 390, undefined);
      try {
        expect(await layout(tab)).toBe('narrow');
        expect(await tab.locator('[data-pack-list]').count()).toBe(1);
        expect(await tab.locator('[data-side-expand]').count()).toBe(0);
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        await shoot(tab, `workspace-390-${scheme}.png`);
      } finally {
        await context.close();
      }
    });
});
