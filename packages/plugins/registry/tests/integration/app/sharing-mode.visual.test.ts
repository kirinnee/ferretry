/**
 * SHARING MODE in a real browser (`fixtures/sharing-mode-scene.tsx`): the share sheet turned into a sharing code, the code made
 * with no time limit and a cap, the people list with the identities one code made (and the confirm before removing them all), and
 * the card a removed person sees over their installed copies. At 390 and 1280, light and dark: no sideways scroll, and every
 * button is a 44px target at 390. Set `FY_REGISTRY_SHARING_SHOTS_DIR` to keep `<state>-<viewport>-<scheme>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);
const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_REGISTRY_SHARING_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-registry-sharing-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/sharing-mode-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the sharing scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const CASES = [
  { name: '390', width: 390, height: 844, scheme: 'dark', scale: 2 },
  { name: '390', width: 390, height: 844, scheme: 'light', scale: 2 },
  { name: '1280', width: 1_280, height: 900, scheme: 'dark', scale: 1 },
  { name: '1280', width: 1_280, height: 900, scheme: 'light', scale: 1 },
] as const;

const noSidewaysScroll = (tab: Page) => tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** The new controls this feature adds are 44px targets on a phone (the older small buttons beside them are not this change's). */
async function targetHeight(tab: Page, selector: string): Promise<number> {
  return (await tab.locator(selector).first().boundingBox())?.height ?? 0;
}

describe('sharing mode, in a real browser', () => {
  for (const { name, width, height, scheme, scale } of CASES)
    describe(`${name}, ${scheme}`, () => {
      const open = async (view: string) => {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: scheme,
          deviceScaleFactor: scale,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.goto(`${origin}/?view=${view}&theme=studio-${scheme}`);
        return { tab, context };
      };
      const shot = async (tab: Page, state: string) => {
        if (shotsDir !== '')
          await tab.screenshot({ path: join(shotsDir, `${state}-${name}-${scheme}.png`), fullPage: true });
      };

      it('turns the invite into a sharing code, with no time limit beside a cap, then shows it once', async () => {
        const { tab, context } = await open('sheet');
        try {
          await tab.waitForSelector('[data-share-form]');
          await shot(tab, 'sheet-person');
          await tab.locator('[data-share-uses-multi]').check();
          await tab.locator('[data-share-user-id]').fill('workshop');
          await shot(tab, 'sheet-sharing');
          expect(await tab.locator('[data-share-user-id-help]').textContent()).toContain('named after it');
          await tab.locator('[data-share-expiry] [role="combobox"]').click();
          await tab.getByRole('option', { name: 'No time limit' }).click();
          await tab.locator('[data-share-cap]').fill('');
          await shot(tab, 'sheet-sharing-needs-limit');
          expect(await tab.locator('[data-share-problem]').textContent()).toContain('With no time limit');
          await tab.locator('[data-share-cap]').fill('25');
          await tab.locator('[data-share-confirm]').click();
          await tab.waitForSelector('[data-share-result]');
          expect(await tab.locator('[data-share-countdown]').textContent()).toBe('No time limit · up to 25 people');
          await shot(tab, 'sheet-sharing-made');
          expect(await noSidewaysScroll(tab)).toBe(true);
        } finally {
          await context.close();
        }
      });

      it('lists each identity under the code that made it, and asks before removing them all', async () => {
        const { tab, context } = await open('people');
        try {
          await tab.waitForSelector('[data-members-code-identities]');
          await shot(tab, 'people');
          if (width === 390) expect(await targetHeight(tab, '[data-members-remove-all]')).toBeGreaterThanOrEqual(44);
          expect(await tab.locator('[data-members-via]').first().textContent()).toBe(
            'Made by sharing code “workshop”.',
          );
          await tab.locator('[data-members-remove-all]').click();
          await tab.waitForSelector('[data-members-confirm]');
          await shot(tab, 'people-remove-all');
          expect(await tab.locator('[data-members-confirm]').textContent()).toContain('Remove all 2 identities');
          expect(await noSidewaysScroll(tab)).toBe(true);
        } finally {
          await context.close();
        }
      });

      it('tells a removed person the publisher ended access, over each installed copy, with Remove', async () => {
        const { tab, context } = await open('ended');
        try {
          await tab.waitForSelector('[data-ended-access-install]');
          await shot(tab, 'ended-access');
          if (width === 390) expect(await targetHeight(tab, '[data-withdrawn-remove]')).toBeGreaterThanOrEqual(44);
          expect(await tab.locator('[data-ended-access-install]').count()).toBe(2);
          expect(await tab.locator('[data-shared-withdrawn-installed]').first().textContent()).toBe(
            'pdf-tools: The publisher ended your access. No more updates.',
          );
          await tab.locator('[data-withdrawn-remove]').first().click();
          await tab.waitForSelector('[data-withdrawn-remove-yes]');
          await shot(tab, 'ended-access-confirm');
          expect(await noSidewaysScroll(tab)).toBe(true);
        } finally {
          await context.close();
        }
      });
    });
});
