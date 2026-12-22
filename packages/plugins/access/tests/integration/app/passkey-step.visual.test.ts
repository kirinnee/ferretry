/**
 * THE `access.passkey` STEP in a real browser over fake data (`fixtures/passkey-step-scene.tsx`): the real `PasskeyStep`
 * in the real `StepPageFrame`, a fake machine and a fake credential container (no real passkey is ever made).
 *
 *  - onboarding O3: "Add a passkey" is the footer's primary and "Not now" its one quiet action (each at least 44px tall);
 *    the body draws no button, Back and Finish later are the step bar's;
 *  - nothing scrolls sideways at 390 or 1280;
 *  - arrow, Home and End do nothing; Enter and Space on "Not now" leave the page; a press on "Add a passkey" ends on
 *    "Passkey added".
 *
 * Set `FY_PASSKEY_STEP_SHOTS_DIR` to keep `<viewport>-<scheme>-<case>.png` (`buttons`, `added`).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PASSKEY_STEP_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-passkey-step-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/passkey-step-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the passkey step scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body,#root{height:100%}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: 'desktop-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: 'desktop-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: 'phone-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
type Variant = (typeof VARIANTS)[number];

const open = async (variant: Variant) => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    colorScheme: variant.scheme,
    reducedMotion: 'reduce',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  await tab.goto(`${origin}/?theme=studio-${variant.scheme}`);
  await tab.waitForSelector('[data-step-footer] [data-step-quiet]');
  await tab.evaluate(async () => await document.fonts.ready);
  return { tab, problems, close: async () => await context.close() };
};

const shot = async (tab: Page, variant: Variant, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${name}.png`) });
};

const box = async (tab: Page, selector: string) => {
  const found = await tab.locator(selector).first().boundingBox();
  if (found === null) throw new Error(`no box for ${selector}`);
  return found;
};

describe('the access.passkey step, in a real browser', () => {
  for (const variant of cells(VARIANTS)) {
    it(`${variant.name}: the footer holds the two answers, the body none, no sideways scroll`, async () => {
      const { tab, problems, close } = await open(variant);
      try {
        await shot(tab, variant, 'buttons');
        // Onboarding O3: the body draws words only; "Add a passkey" is the footer's primary and "Not now" its one quiet action.
        expect(await tab.locator('[data-passkey-step] button').count(), 'no button in the body').toBe(0);
        const row = await tab
          .locator('[data-step-footer] button')
          .evaluateAll(nodes =>
            nodes.map(node => ({ text: node.textContent?.trim(), h: node.getBoundingClientRect().height })),
          );
        expect(row.map(button => button.text)).toEqual(['Not now', 'Add a passkey']);
        for (const button of row) expect(button.h).toBeGreaterThanOrEqual(44);
        const quiet = await tab.locator('[data-step-quiet]').evaluate(node => node.getAttribute('data-variant'));
        expect(quiet, 'Not now is the one quiet action').toBe('quiet');
        expect(await tab.locator('[data-variant="primary"]').count(), 'one primary').toBe(1);
        // Back and Finish later are the bar's, never beside the primary.
        expect(await tab.locator('[data-step-progress] [data-step-back]').count()).toBe(1);
        expect(await tab.locator('[data-step-progress] [data-step-later]').count()).toBe(1);
        expect(
          await tab.locator('[data-step-footer] [data-step-back], [data-step-footer] [data-step-later]').count(),
        ).toBe(0);
        const add = await box(tab, '[data-step-next]');
        const notNow = await box(tab, '[data-step-quiet]');
        // Onboarding O1: a phone's primary is the full column and the quiet action sits under it; a desktop's row is one line, Not now before Add.
        if (variant.phone) {
          expect(add.width, 'the primary is the column').toBeGreaterThan(variant.width - 40);
          expect(notNow.y, 'Not now is under Add').toBeGreaterThan(add.y + add.height - 1);
        } else {
          expect(add.width).toBeLessThan(variant.width * 0.6);
          expect(Math.abs(notNow.y - add.y), 'one row').toBeLessThanOrEqual(1);
          expect(notNow.x, 'Not now is left of Add').toBeLessThan(add.x);
        }
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
        ).toBe(true);

        // Moving through the page by key starts nothing: no ceremony, no leaving.
        await tab.locator('[data-step-quiet]').focus();
        for (const key of ['ArrowRight', 'ArrowDown', 'Home', 'End']) await tab.keyboard.press(key);
        const seen = () =>
          tab.evaluate(
            () => (window as unknown as { __passkeyScene: { creates: number; nexts: number } }).__passkeyScene,
          );
        expect((await seen()).creates).toBe(0);
        expect((await seen()).nexts).toBe(0);
        expect(await tab.locator('[data-passkey-step-added]').count()).toBe(0);
        // Enter and Space on "Not now" act (it moves on); then Space on "Add a passkey" runs the fake ceremony.
        await tab.locator('[data-step-quiet]').focus();
        await tab.keyboard.press('Enter');
        await tab.keyboard.press('Space');
        expect((await seen()).nexts).toBe(2);
        await tab.locator('[data-step-next]').focus();
        await tab.keyboard.press('Space');
        await tab.waitForSelector('[data-passkey-step-added]');
        // Added: the footer is Next again and the quiet action is gone. The note and the footer are two renders: wait for the footer's.
        await tab.waitForSelector('[data-step-quiet]', { state: 'detached' });
        expect(await tab.locator('[data-step-quiet]').count()).toBe(0);
        expect(((await tab.locator('[data-step-next]').textContent()) ?? '').trim()).toBe('Next');
        await shot(tab, variant, 'added');
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });
  }
});
