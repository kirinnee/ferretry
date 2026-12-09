/**
 * THE LOOPS LIST ON A PHONE, in a real browser, light and dark: nothing runs off the screen, every row is a real tap target, and
 * a long title wraps inside its row instead of pushing the state chip off. Set `FY_LOOPS_SHOTS_DIR` to keep the screenshots.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_LOOPS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-loops-list-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/loops-list-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the loops scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const { css, js } = await build();
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('the loops list on a phone', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`fits the screen, with real tap targets and a long title kept inside its row (${scheme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        colorScheme: scheme,
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      try {
        await tab.goto(`${origin}/?theme=studio-${scheme}`);
        await tab.waitForSelector('.fy-loops-row');
        const measured = await tab.evaluate(() => {
          const rows = [...document.querySelectorAll<HTMLElement>('.fy-loops-row')].map(row => {
            const box = row.getBoundingClientRect();
            const link = row.querySelector<HTMLElement>('.fy-loops-row__link')?.getBoundingClientRect();
            const chip = row.querySelector<HTMLElement>('.kt-badge')?.getBoundingClientRect();
            const text = row.querySelector<HTMLElement>('.kt-badge__text');
            return {
              left: box.left,
              right: box.right,
              linkHeight: link?.height ?? 0,
              chipRight: chip?.right ?? 0,
              chipCut: text === null ? true : text.scrollWidth > text.clientWidth,
            };
          });
          return {
            rows,
            scrollWidth: document.documentElement.scrollWidth,
            width: document.documentElement.clientWidth,
          };
        });
        expect(measured.rows).toHaveLength(3);
        expect(measured.scrollWidth, 'nothing scrolls sideways').toBeLessThanOrEqual(measured.width);
        for (const row of measured.rows) {
          expect(row.left).toBeGreaterThanOrEqual(0);
          expect(row.right, 'a row stays inside the screen').toBeLessThanOrEqual(measured.width);
          expect(row.chipRight, 'the state chip stays inside its row').toBeLessThanOrEqual(row.right);
          expect(row.chipCut, 'the state word is whole, not cut to a letter').toBe(false);
          expect(row.linkHeight, 'a row is at least a 44px target').toBeGreaterThanOrEqual(44);
        }
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `phone-${scheme}.png`) });
      } finally {
        await context.close();
      }
    }, 120_000);
});
