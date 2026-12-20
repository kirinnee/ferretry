/**
 * SETTINGS › PROJECT TOOLS in a real browser over fake data, at 1280 and 390 wide, light and dark: the tools, the waiting
 * request, a search and an ask draw without sideways scrolling, and on a phone every button is a full touch target.
 *
 * Set `FY_TOOLS_SHOTS_DIR` to keep `<viewport>-<scheme>-<step>.jpg`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm as removeTree } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, Page } from 'playwright-core';

const shotsDir = process.env.FY_TOOLS_SHOTS_DIR ?? '';

let browser: Browser;
let built = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'ferretry-tools-settings-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', built, '--entry', 'fixtures/tools-settings-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the tools settings scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  if (built !== '') await removeTree(built, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

const sideways = async (page: Page): Promise<number> =>
  await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

describe('Settings › Project tools', () => {
  for (const variant of VARIANTS)
    for (const scheme of ['light', 'dark'] as const)
      it(`draws the tools, a search and an ask (${variant.name}, ${scheme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: variant.width, height: variant.height },
          colorScheme: scheme,
          hasTouch: variant.phone,
          isMobile: variant.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        // The window, never `fullPage`: a full-page capture on a phone context drops its touch emulation, and everything
        // after it draws at desktop size. A second window shows what is below the fold.
        const shot = async (step: string): Promise<void> => {
          if (shotsDir === '') return;
          const take = async (name: string): Promise<void> => {
            await page.screenshot({
              path: join(shotsDir, `${variant.name}-${scheme}-${name}.jpg`),
              type: 'jpeg',
              quality: 55,
            });
          };
          await page.evaluate(() => window.scrollTo(0, 0));
          await take(step);
          const below = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
          if (below <= 0) return;
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await take(`${step}-below`);
          await page.evaluate(() => window.scrollTo(0, 0));
        };
        const address = `${origin}/?theme=studio-${scheme}`;
        try {
          await page.goto(address);
          await page.waitForSelector('[data-tool-row="AWS CLI"]');
          expect(await sideways(page), 'nothing scrolls sideways').toBeLessThanOrEqual(0);
          await shot('tools');

          await page.fill('input[type="search"]', 'ripgrep');
          await page.click('button[type="submit"]');
          await page.waitForSelector('[data-tool-row="ripgrep"]');
          await page.click('[data-tool-row="ripgrep"] button');
          await page.waitForSelector('text=mira has your message');
          expect(await sideways(page), 'nothing scrolls sideways').toBeLessThanOrEqual(0);
          // Words that do not fit a button are cut off inside it without the page scrolling: each button is asked itself.
          expect(
            await page.$$eval('[data-tools-tab] button, [data-tools-tab] a.kt-btn', nodes =>
              nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent),
            ),
            'no button cuts off its words',
          ).toEqual([]);
          if (variant.phone) {
            // The check only counts on a touch screen, or the 44 px floor never applies.
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'a coarse pointer').toBe(true);
            const small = await page.$$eval('[data-tools-tab] button, [data-tools-tab] a.kt-btn', nodes =>
              nodes
                .map(node => ({ words: node.textContent, height: Math.round(node.getBoundingClientRect().height) }))
                .filter(found => found.height < 44),
            );
            expect(small, 'every button is a full touch target').toEqual([]);
          }
          await shot('asked');

          // The update list: what is offered and what failed, then the press, said at once.
          await page.locator('[data-tool-update="jq"] button').scrollIntoViewIfNeeded();
          await page.screenshot(
            shotsDir === ''
              ? {}
              : { path: join(shotsDir, `${variant.name}-${scheme}-updates.jpg`), type: 'jpeg', quality: 55 },
          );
          // The press first finds the exact new program; both are shown whole, and nothing is sent yet.
          await page.click('[data-tool-update="jq"] button');
          await page.waitForSelector('[data-tool-program="New"]');
          await page.locator('[data-tool-update="jq"]').scrollIntoViewIfNeeded();
          expect(await sideways(page), 'nothing scrolls sideways').toBeLessThanOrEqual(0);
          if (variant.phone)
            for (const copy of await page.locator('[data-tool-update="jq"] button').all())
              expect((await copy.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43.5);
          await page.screenshot(
            shotsDir === ''
              ? {}
              : { path: join(shotsDir, `${variant.name}-${scheme}-approve.jpg`), type: 'jpeg', quality: 55 },
          );
          await page.click('text=Approve update');
          await page.waitForSelector('text=Updating…');
          expect(await sideways(page), 'nothing scrolls sideways').toBeLessThanOrEqual(0);

          await page.goto(`${address}&ferrets=none`);
          await page.waitForSelector('[data-tools-no-ferret]');
          expect(await sideways(page), 'nothing scrolls sideways').toBeLessThanOrEqual(0);
          await shot('no-ferret');
          // The way out when nobody is running: the button itself, in the picture.
          const view = async (name: string): Promise<void> => {
            if (shotsDir === '') return;
            await page.screenshot({
              path: join(shotsDir, `${variant.name}-${scheme}-${name}.jpg`),
              type: 'jpeg',
              quality: 55,
            });
          };
          await page.fill('input[type="search"]', 'ripgrep');
          await page.click('button[type="submit"]');
          const start = page.locator('[data-tool-row="ripgrep"] a.kt-btn');
          await start.scrollIntoViewIfNeeded();
          expect(await start.textContent()).toBe('New ferret to set up ripgrep');
          if (variant.phone) expect((await start.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43.5);
          await view('no-ferret-button');

          await page.goto(`${address}&send=fail`);
          await page.fill('input[type="search"]', 'ripgrep');
          await page.click('button[type="submit"]');
          await page.click('[data-tool-row="ripgrep"] button');
          // Said in both places: under Waiting and on the result itself, which is the one pictured.
          const failed = page.locator('[data-tool-row="ripgrep"] [data-tools-failed]').last();
          await failed.scrollIntoViewIfNeeded();
          expect(await sideways(page), 'nothing scrolls sideways').toBeLessThanOrEqual(0);
          await view('not-sent');

          await page.goto(`${address}&view=ask`);
          await page.waitForSelector('[data-tools-ask] >> text=sha256-TmV3');
          expect(await sideways(page), 'the whole revision and hashes wrap').toBeLessThanOrEqual(0);
          await view('ask');

          await page.goto(`${address}&view=install-ask`);
          await page.waitForSelector('[data-tools-install-ask] >> text=AWS_AWS_AWS_PROFILE');
          expect(
            await sideways(page),
            'the initial install address, hash, skill and secret names wrap',
          ).toBeLessThanOrEqual(0);
          const facts = page.locator('[data-tools-install-ask] code');
          expect(await facts.allTextContents()).toContain(
            'github:example/aws-login/3f0b6a1c9d2e4875b0a1c6f9e2d4837a5b1c9e0f#awscli2',
          );
          await shot('install-ask');
          await page.getByRole('button', { name: 'Allow', exact: true }).scrollIntoViewIfNeeded();
          if (variant.phone)
            expect(
              (await page.getByRole('button', { name: 'Allow', exact: true }).boundingBox())?.height ?? 0,
            ).toBeGreaterThanOrEqual(43.5);
          await view('install-ask-allow');
        } finally {
          await context.close();
        }
      }, 60_000);
});
