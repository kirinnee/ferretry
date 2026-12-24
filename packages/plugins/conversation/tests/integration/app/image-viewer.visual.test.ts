/**
 * THE APP'S ONE IMAGE VIEWER, opened from a picture in a message, in a real browser over fake data
 * (`fixtures/image-viewer-scene.tsx`): on a phone (390, dark), it opens full-screen, says the picture's resolution and Escape closes it.
 * No console error, no sideways scroll.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

// A cold browser launch is slow; every scene below is one launch plus a short walk.
setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-image-viewer-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/image-viewer-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the image viewer scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const PHONE = { name: '390', width: 390, height: 844, phone: true } as const;
const DESK = { width: 1280, height: 900 } as const;

const TRIGGER = 'button[data-fy-render-zoom-trigger]';
const VIEWER = '[data-testid="image-viewer"]';

const withScene = async (
  viewport: typeof PHONE,
  ctx: 'chat&slow=1',
  run: (tab: Page) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: 'dark',
    deviceScaleFactor: 2,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  try {
    await tab.goto(`${origin}/?theme=studio-dark&ctx=${ctx}`);
    try {
      await tab.waitForSelector(`${TRIGGER} img`, { timeout: 10_000 });
    } catch (error) {
      throw new Error(
        `the scene did not draw: ${String(error)}\n${problems.join('\n')}\n${(await tab.locator('body').innerText()).slice(0, 1500)}\n${(await tab.content()).match(/data-fy-render[^ >]*/gu)?.join(' ')}`,
      );
    }
    await run(tab);
    expect(problems, 'no page errors').toEqual([]);
  } finally {
    await context.close();
  }
};

const readout = (tab: Page): Promise<string> =>
  tab.locator('[data-testid="image-viewer-readout"]').innerText({ timeout: 5_000 });

/** "Opening the picture…" while the viewer's code is on its way: a small box in the middle of the screen. */
const expectSmallBox = async (
  tab: Page,
  screen: { readonly width: number; readonly height: number },
): Promise<void> => {
  const box = await tab.locator('[data-picture-opening] [role="status"]').boundingBox();
  if (box === null) throw new Error('the box has no size');
  expect(box.height).toBeLessThan(160);
  expect(box.width).toBeLessThan(300);
  expect(Math.abs(box.x + box.width / 2 - screen.width / 2)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height / 2 - screen.height / 2)).toBeLessThan(2);
};

describe('the image viewer, opened from a picture in a message', () => {
  it('says it is opening in a small box that moves nothing, opens full-screen, says the resolution, closes with Escape (390)', async () => {
    await withScene(PHONE, 'chat&slow=1', async tab => {
      const picture = tab.locator(`${TRIGGER} img`).first();
      const before = await picture.boundingBox();
      await tab.locator(TRIGGER).first().click();
      const words = tab.locator('[data-picture-opening] [role="status"]');
      await words.waitFor({ state: 'visible' });
      expect(await words.innerText()).toContain('Opening the picture…');
      await expectSmallBox(tab, PHONE);
      expect(await picture.boundingBox()).toEqual(before);
      // A second tap goes through the box to the picture and changes nothing; the box is as small on a wide screen (the same page).
      await tab.locator(TRIGGER).first().click();
      await tab.setViewportSize(DESK);
      await expectSmallBox(tab, DESK);
      await tab.setViewportSize({ width: PHONE.width, height: PHONE.height });
      expect(await tab.locator(VIEWER).count()).toBe(0);
      await tab.evaluate(() => (window as unknown as { viewerArrives: () => void }).viewerArrives());
      await tab.waitForSelector(VIEWER, { state: 'visible' });
      await tab.waitForSelector('[data-testid="image-viewer-readout"]');
      expect(await readout(tab)).toMatch(/· 1800×1200$/u);
      expect(await tab.locator(VIEWER).count()).toBe(1);
      expect(await tab.locator('[data-picture-opening]').count()).toBe(0);
      const box = await tab.locator(VIEWER).boundingBox();
      expect(box?.width).toBe(PHONE.width);
      expect(box?.height).toBe(PHONE.height);
      const overflow = await tab.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await tab.keyboard.press('Escape');
      await tab.waitForSelector(VIEWER, { state: 'detached' });
      expect(await tab.evaluate(() => document.activeElement?.hasAttribute('data-fy-render-zoom-trigger'))).toBe(true);
    });
  });
});
