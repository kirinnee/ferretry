/**
 * THE RE-RUN BUTTON in a real browser over fake data (`fixtures/rerun-scene.tsx`): on a red run's page and under a red run's row
 * in the CI tab, idle, then started, refused and "not known"; light and dark, phone and desktop. A red check from another CI has
 * a line and no button. Nothing sticks out past the page, and the button is a real touch target on a phone.
 *
 * Set `FY_RERUN_SHOTS_DIR` to keep `<viewport>-<scheme>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_RERUN_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-rerun-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', resolve(packageRoot, 'fixtures/rerun-scene.tsx')],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the re-run scene did not build (${code}):\n${stderr}\n${stdout}`);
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

const VARIANTS = [
  { name: '1280-light', width: 1_280, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, phone: true, scheme: 'dark' },
] as const;
type Variant = (typeof VARIANTS)[number];

const open = async (
  variant: Variant,
  query: string,
  ready: string,
): Promise<{ page: Page; close: () => Promise<void>; problems: string[] }> => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: 900 },
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    colorScheme: variant.scheme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${origin}/?theme=studio-${variant.scheme}&${query}`);
  await page.waitForSelector(`[data-scene-ready] ${ready}`);
  return { page, close: async () => await context.close(), problems };
};

const shot = async (page: Page, variant: Variant, name: string): Promise<void> => {
  if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${variant.name}-${name}.png`), fullPage: true });
};

const noSidewaysScroll = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
};

/** The element sits inside the viewport's width. */
const insideThePage = async (page: Page, selector: string): Promise<void> => {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, `${selector} is drawn`).not.toBeNull();
  const width = page.viewportSize()?.width ?? 0;
  expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= width + 0.5, `${selector} stays inside`).toBe(
    true,
  );
};

describe('the re-run button', () => {
  for (const variant of VARIANTS) {
    it(`${variant.name}: run page: one button, a real touch target, then "re-run started"`, async () => {
      const { page, close, problems } = await open(variant, 'view=run', '[data-ci-run-page]');
      try {
        expect(await page.locator('[data-rerun-button]').count()).toBe(1);
        await insideThePage(page, '[data-rerun-button]');
        const box = await page.locator('[data-rerun-button]').boundingBox();
        expect(box?.height ?? 0, 'tall enough to tap').toBeGreaterThanOrEqual(variant.phone ? 32 : 24);
        await noSidewaysScroll(page);
        await shot(page, variant, 'run-idle');
        await page.locator('[data-rerun-button]').click();
        await page.waitForSelector('[data-rerun-result="started"]');
        expect(await page.locator('[data-rerun-button]').count()).toBe(0);
        await insideThePage(page, '[data-rerun-result="started"]');
        await noSidewaysScroll(page);
        await shot(page, variant, 'run-started');
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });

    it(`${variant.name}: run page: a refusal is said in words and the button stays`, async () => {
      const { page, close, problems } = await open(variant, 'view=run&answer=refused', '[data-ci-run-page]');
      try {
        await page.locator('[data-rerun-button]').click();
        await page.waitForSelector('[data-rerun-result="failed"]');
        expect(await page.locator('[data-rerun-result="failed"]').textContent()).toContain('still going');
        expect(await page.locator('[data-rerun-button]').count()).toBe(1);
        await insideThePage(page, '[data-rerun-result="failed"]');
        await noSidewaysScroll(page);
        await shot(page, variant, 'run-refused');
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });

    it(`${variant.name}: run page: "not known" holds the button and offers Check again`, async () => {
      const { page, close, problems } = await open(variant, 'view=run&answer=unknown', '[data-ci-run-page]');
      try {
        await page.locator('[data-rerun-button]').click();
        await page.waitForSelector('[data-rerun-result="unknown"]');
        expect(await page.locator('[data-rerun-button]').count()).toBe(0);
        await insideThePage(page, '[data-rerun-result="unknown"]');
        await noSidewaysScroll(page);
        await shot(page, variant, 'run-unknown');
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });

    it(`${variant.name}: CI tab: the button sits under the red run's row, the other CI's check has a line`, async () => {
      const { page, close, problems } = await open(variant, 'view=tab', '[data-ci-tab]');
      try {
        expect(await page.locator('[data-rerun-button]').count()).toBe(1);
        expect(await page.locator('[data-rerun-unavailable]').count()).toBe(1);
        expect(await page.locator('a [data-rerun-button]').count(), 'the button is not inside the row link').toBe(0);
        await insideThePage(page, '[data-rerun-button]');
        await insideThePage(page, '[data-rerun-unavailable]');
        await noSidewaysScroll(page);
        await shot(page, variant, 'tab-idle');
        await page.locator('[data-rerun-button]').click();
        await page.waitForSelector('[data-rerun-result="started"]');
        await noSidewaysScroll(page);
        await shot(page, variant, 'tab-started');
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });
  }
});
