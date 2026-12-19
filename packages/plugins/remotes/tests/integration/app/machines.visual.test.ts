/**
 * SETTINGS › MACHINES in a real browser, at a phone (390) and a desktop (1280), light and dark, over fake data
 * (`fixtures/machines-scene.tsx`): the list, the revoke ask, Add machine with its code, and the empty state. Each shows its
 * words, and none scrolls sideways. Set `FY_MACHINES_SHOTS_DIR` to keep `<viewport>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_MACHINES_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-machines-scene-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/machines-scene.tsx'],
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('Settings › Machines', () => {
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      it(`draws the list, the ask, the code and the empty state, and never scrolls sideways (${viewport.name}, ${scheme})`, async () => {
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
        const open = async (state: string): Promise<Page> => {
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${scheme}&state=${state}`);
          await tab.waitForSelector('[data-machines-tab]', { timeout: 15_000 });
          return tab;
        };
        const noSidewaysScroll = async (tab: Page): Promise<void> =>
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        const shot = async (tab: Page, state: string): Promise<void> => {
          await noSidewaysScroll(tab);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${state}.png`) });
        };
        try {
          const list = await open('list');
          expect(await list.locator('[data-machine-state="online"]').count()).toBe(2);
          expect(await list.locator('[data-machine-start]').count()).toBe(1);
          await shot(list, 'list');
          await list.getByRole('button', { name: 'Revoke Mac mini (home)' }).click();
          await list.waitForSelector('[data-machine-revoke-ask]');
          expect(await list.locator('[data-machine-revoke-ask]').innerText()).toContain(
            'Mac mini (home) will disconnect now',
          );
          await list.waitForTimeout(500);
          await shot(list, 'ask');
          await list.getByRole('button', { name: 'Cancel' }).click();
          await list.getByRole('button', { name: 'Add machine' }).click();
          await list.waitForSelector('[data-machine-install]');
          expect(await list.locator('[data-machine-install]').getAttribute('aria-hidden')).toBe('true');
          expect(await list.locator('[data-machine-qr]').count()).toBe(1);
          await list.waitForTimeout(500);
          await shot(list, 'add');
          const empty = await open('empty');
          expect(await empty.locator('body').innerText()).toContain('No remote machines yet');
          await shot(empty, 'empty');
        } finally {
          await context.close();
        }
      });
});
