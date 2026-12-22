/**
 * SETTINGS › PROXIES in a real browser, at a phone (390) and a desktop (1280), light and dark, over fake data
 * (`fixtures/proxies-scene.tsx`): approved and unapproved workers with a 64-character name, without sideways scrolling.
 * Set `FY_PROXIES_SHOTS_DIR` to keep `<viewport>-<scheme>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PROXIES_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-proxies-scene-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/proxies-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(built.css, 'utf8');
  const js = await readFile(built.js, 'utf8');
  // This scene has no fixed app shell: let the document scroll as Settings' content pane does in the app.
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}\nhtml,body{height:auto;min-height:100%;overflow:auto}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('Settings › Proxies worker approval', () => {
  for (const viewport of VIEWPORTS)
    it(`offers fresh input on an approved row without sideways scrolling (${viewport.name})`, async () => {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      try {
        const tab = await context.newPage();
        await tab.goto(`${server?.url.origin}/?signIn=missing`);
        await tab.getByRole('button', { name: 'Finish sign-in', exact: true }).click();
        expect(await tab.getByLabel('Username for home').isVisible()).toBe(true);
        expect(await tab.getByLabel('Password for home').isVisible()).toBe(true);
        expect(await tab.getByRole('button', { name: 'Save sign-in', exact: true }).isDisabled()).toBe(true);
        const actions = tab.locator('[data-proxy-row="home"] [data-action-row]');
        const buttons = [
          tab.getByRole('button', { name: 'Save sign-in', exact: true }),
          tab.getByRole('button', { name: 'Cancel', exact: true }),
          tab.getByRole('button', { name: 'Remove the proxy home', exact: true }),
        ];
        expect(await actions.count()).toBe(1);
        const boxes = [];
        for (const button of buttons) {
          const box = await button.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(
            await button.evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize)),
          ).toBeGreaterThanOrEqual(13);
          boxes.push(box!);
        }
        if (viewport.phone) {
          const row = (await actions.boundingBox())!;
          for (const box of boxes) expect(Math.abs(box.width - row.width)).toBeLessThan(1);
        } else {
          for (const box of boxes) expect(Math.abs(box.y - boxes[0]!.y)).toBeLessThan(1);
        }
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        if (shotsDir !== '') {
          await tab.screenshot({ path: join(shotsDir, `${viewport.name}-sign-in.png`), fullPage: true });
          await tab.screenshot({
            path: join(shotsDir, `${viewport.name}-sign-in.jpg`),
            type: 'jpeg',
            quality: 30,
            fullPage: true,
          });
        }
      } finally {
        await context.close();
      }
    });

  for (const viewport of VIEWPORTS)
    it(`offers explicit default-off owner sign-in deletion with normal controls (${viewport.name})`, async () => {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      try {
        const tab = await context.newPage();
        await tab.goto(`${server?.url.origin}/`);
        await tab.getByRole('button', { name: 'Remove the proxy home', exact: true }).click();
        const dialog = tab.getByRole('dialog');
        const tick = dialog.locator('[data-proxy-remove-sign-in]');
        await tab.waitForFunction(
          () => document.querySelector<HTMLInputElement>('[data-proxy-remove-sign-in]')?.disabled === false,
        );
        expect(await tick.isChecked()).toBe(false);
        expect(await dialog.innerText()).toContain('PROXY_POOL_HOME_USER');
        expect(await dialog.innerText()).toContain('PROXY_POOL_HOME_PASS');
        expect(await dialog.innerText()).toContain('In every terminal');
        expect(await dialog.innerText()).toContain('secretEnvironment.PROXY_PASSWORD');
        for (const button of await dialog.getByRole('button').all())
          expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        if (shotsDir !== '') {
          await tab.screenshot({ path: join(shotsDir, `${viewport.name}-owner-remove.png`), fullPage: true });
          await tab.screenshot({
            path: join(shotsDir, `${viewport.name}-owner-remove.jpg`),
            type: 'jpeg',
            quality: 30,
            fullPage: true,
          });
        }
      } finally {
        await context.close();
      }
    });

  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      it(`draws approval states without sideways scrolling (${viewport.name}, ${scheme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: scheme,
        });
        try {
          const tab = await context.newPage();
          await tab.goto(`${server?.url.origin}/?theme=studio-${scheme}`);
          await tab.waitForSelector('[data-proxy-workers]');
          expect(await tab.locator('[data-proxy-workers]').innerText()).toContain('Approved for home');
          expect(await tab.locator('[data-proxy-workers]').innerText()).toContain('Not approved for home');
          expect(await tab.locator('[data-proxy-workers]').innerText()).toContain('W'.repeat(64));
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          for (const row of await tab.locator('[data-proxy-workers] li').all()) {
            const bounds = await row.boundingBox();
            expect(bounds).not.toBeNull();
            if (viewport.phone) expect(bounds!.height).toBeGreaterThan(100);
            else {
              expect(bounds!.height).toBeLessThan(80);
              expect((await row.locator('strong').boundingBox())!.width).toBeGreaterThan(40);
            }
          }
          await tab.getByRole('button', { name: 'Approve sign-in', exact: true }).scrollIntoViewIfNeeded();
          await tab.evaluate(() => window.scrollTo(0, 0));
          if (shotsDir !== '') {
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}.png`), fullPage: true });
            await tab.screenshot({
              path: join(shotsDir, `${viewport.name}-${scheme}.jpg`),
              type: 'jpeg',
              quality: 30,
              fullPage: true,
            });
          }
        } finally {
          await context.close();
        }
      });
});
