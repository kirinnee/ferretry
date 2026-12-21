/**
 * THE ONBOARDING "YOUR MCP SERVERS" STEP in a real browser over fake data (`fixtures/mcp-step-scene.tsx`): the pick list with
 * nothing ticked, a ticked row showing the whole command and who gets it, then the check of what was added, signed in and
 * tested with one result of each kind. No sideways scroll and every row and footer button at least 44px tall, at 390 and
 * 1280, light and dark.
 *
 * Set `FY_MCP_STEP_SHOTS_DIR` to keep `<viewport>-<scheme>-<case>.jpg`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_MCP_STEP_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-mcp-step-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/mcp-step-scene.tsx'],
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
type Variant = (typeof VARIANTS)[number];

const open = async (variant: Variant) => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: variant.scheme,
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  await tab.goto(`${origin}/?theme=studio-${variant.scheme}`);
  await tab.waitForSelector('[data-testid="mcp-step"]');
  await tab.waitForTimeout(400);
  return { tab, problems, close: async () => await context.close() };
};

const shot = async (tab: Page, variant: Variant, name: string): Promise<void> => {
  // JPEG at CSS pixels: small enough to fetch from a test server. The wait lets a control's transition finish.
  if (shotsDir !== '') await tab.waitForTimeout(350);
  if (shotsDir !== '')
    await tab.screenshot({ path: join(shotsDir, `${variant.name}-${name}.jpg`), quality: 72, scale: 'css' });
};

/** Waits for the footer's main button to read `words`. */
const says = (tab: Page, words: string): Promise<void> => tab.locator('[data-step-next]', { hasText: words }).waitFor();

const sideways = (tab: Page) =>
  tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tall = async (tab: Page, selector: string): Promise<number> =>
  (await tab.locator(selector).first().boundingBox())?.height ?? 0;

for (const variant of VARIANTS)
  describe(`the MCP servers step, ${variant.name}`, () => {
    it('lists with nothing ticked, shows the whole command once ticked, then signs in and tests', async () => {
      const { tab, problems, close } = await open(variant);
      try {
        expect(await tab.locator('[data-testid="mcp-step"] input[type="checkbox"]:checked').count()).toBe(0);
        await says(tab, 'Next');
        expect(await tall(tab, '[data-testid="mcp-step"] [data-choice]')).toBeGreaterThanOrEqual(44);
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        // The row that cannot be added has no box to tick.
        expect(await tab.locator('[data-choice][aria-disabled="true"] .fy-cl__tick').isVisible()).toBe(false);
        await shot(tab, variant, '1-list');

        await tab.locator('[data-choice]', { hasText: 'issue-tracker' }).click();
        await tab.locator('[data-choice]', { hasText: 'docs' }).click();
        await tab.getByRole('radio', { name: 'Some profiles' }).first().click();
        expect(await tab.locator('[data-testid="mcp-step"]').innerText()).toContain('--log-level warn');
        await says(tab, 'Pick a profile');
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        await shot(tab, variant, '2-picked');
        await tab.locator('.fy-mcp-profiles').scrollIntoViewIfNeeded();
        await shot(tab, variant, '2b-who');

        await tab.locator('.fy-mcp-profile', { hasText: 'work' }).click();
        await says(tab, 'Add 2 servers');
        expect(await tall(tab, '.fy-mcp-profile')).toBeGreaterThanOrEqual(44);
        await tab.locator('.fy-mcp-profiles').scrollIntoViewIfNeeded();
        await shot(tab, variant, '2c-ready');
        expect(await tall(tab, '[data-step-next]')).toBeGreaterThanOrEqual(44);
        await tab.locator('[data-step-next]').click();
        await tab.waitForSelector('[data-outcome="check"]');
        await tab.locator('[data-mcp-signin="docs"]').click();
        await tab.waitForSelector('.fy-mcp-paste');
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        // The one waiting for its sign-in is not offered for a test.
        await says(tab, 'Test 1 server');
        await shot(tab, variant, '3-sign-in');

        await tab.locator('.fy-mcp-paste input').fill('http://127.0.0.1:9/callback?done');
        await tab.locator('.fy-mcp-paste button[type="submit"]').click();
        await says(tab, 'Test 2 servers');
        await tab.locator('[data-step-next]').click();
        await tab.waitForSelector('[data-server="docs"][data-ok="true"]');
        await tab.waitForSelector('[data-server="issue-tracker"][data-ok="false"]');
        expect(await tab.locator('[data-server="docs"]').innerText()).toContain('docs works: 4 tools.');
        expect(await tab.locator('[data-server="issue-tracker"]').innerText()).toContain(
          'does not work: Could not reach it.',
        );
        if (variant.phone) expect(await tall(tab, '[data-mcp-again]')).toBeGreaterThanOrEqual(44);
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        await shot(tab, variant, '4-tested');
        await tab.locator('[data-mcp-again="issue-tracker"]').scrollIntoViewIfNeeded();
        await shot(tab, variant, '4b-again');
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });
  });
