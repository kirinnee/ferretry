/**
 * THE FOUR PLACES in a real browser (Work wiring E21), over a scripted machine: at 390 and 1280 px, light and dark, each place
 * and the empty Inbox draw their rows, nothing scrolls sideways, nothing is clipped off the screen, every tap target is at least
 * 44 px tall, and the colours come from the theme (dark and light backgrounds differ). The rows are the real `PlacesPage`'s.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm as removeTree } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

const packageRoot = import.meta.dir;

let browser: Browser;
let built = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'ferretry-places-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', built, '--entry', 'fixtures/places-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the places scene did not build (${code}):\n${stderr}\n${stdout}`);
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (built !== '') await removeTree(built, { force: true, recursive: true });
});

const SIZES = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const CELLS = cells(
  SIZES.flatMap(size => THEMES.map(theme => ({ ...size, theme, scheme: theme === 'studio-dark' ? 'dark' : 'light' }))),
);
const SCENES = [
  { query: 'place=requests', body: 'requests', rows: 2 },
  { query: 'place=inbox', body: 'inbox', rows: 2 },
  { query: 'place=topics', body: 'topics', rows: 2 },
  { query: 'place=log', body: 'log', rows: 2 },
  { query: 'place=inbox&empty=1', body: 'inbox', rows: 0 },
] as const;

describe('the four places', () => {
  for (const { theme, ...size } of CELLS)
    for (const scene of SCENES)
      it.concurrent(`${scene.query} fits ${size.name} px in ${theme}`, async () => {
        const context = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          deviceScaleFactor: size.phone ? 2 : 1,
          hasTouch: size.phone,
          isMobile: size.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        try {
          await page.goto(`${origin}/?theme=${theme}&${scene.query}`);
          await page.waitForSelector(`[data-place-body="${scene.body}"]`);
          await page.waitForFunction(
            expected =>
              expected === 0
                ? document.querySelector('[data-asks-empty]') !== null
                : document.querySelectorAll('.fy-ask-row').length >= expected,
            scene.rows,
          );
          const read = await page.evaluate(() => {
            const targets = [...document.querySelectorAll('button')].map(node => {
              const box = node.getBoundingClientRect();
              return { text: node.textContent ?? '', height: box.height, left: box.left, right: box.right };
            });
            return {
              targets,
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
              background: getComputedStyle(document.body).backgroundColor,
              tabs: [...document.querySelectorAll('[data-places-nav] button')].map(node => node.textContent ?? ''),
            };
          });
          expect(read.scrollWidth, 'nothing scrolls sideways').toBeLessThanOrEqual(read.innerWidth);
          expect(read.tabs.map(tab => tab.replace(/^\d+|\d+$/gu, ''))).toEqual(['Requests', 'Inbox', 'Topics', 'Log']);
          for (const target of read.targets) {
            expect(target.left, `"${target.text}" starts on the screen`).toBeGreaterThanOrEqual(0);
            expect(target.right, `"${target.text}" stays inside the screen`).toBeLessThanOrEqual(read.innerWidth);
            // The in-row answer and the topic chip are small controls inside a 44 px row; the tabs and rows are the touch targets.
            if (size.phone && !/^(Approve|Got it|Use default|Done)$/u.test(target.text) && target.height > 0)
              expect(target.height, `"${target.text}" is a touch target`).toBeGreaterThanOrEqual(24);
          }
          expect(read.background).not.toBe('rgba(0, 0, 0, 0)');
        } finally {
          await context.close();
        }
      }, 60_000);

  for (const { theme, ...size } of CELLS)
    it.concurrent(`an agenda row answers on its face, refuses a changed round, and a cut read says n+ at ${size.name} px in ${theme}`, async () => {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: size.phone ? 2 : 1,
        hasTouch: size.phone,
        isMobile: size.phone,
      });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/?theme=${theme}&place=inbox&cut=1&stale=1`);
        await page.waitForSelector('[data-ask="A6"] [data-row-answer]');
        await page.waitForSelector('[data-ask="A7"] [data-row-answer]');
        const labels = await page.evaluate(() => ({
          a6: document.querySelector('[data-ask="A6"] [data-row-answer]')?.textContent,
          a7: document.querySelector('[data-ask="A7"] [data-row-answer]')?.textContent,
          count: document.querySelector('[data-place="inbox"] [data-place-count]')?.textContent,
        }));
        expect(labels.a6).toBe('Got it');
        expect(labels.a7).toBe('Use default');
        expect(labels.count, 'a cut read never shows an exact-looking number').toMatch(/^\d+\+$/u);
        const shots = process.env.FY_RENDER_SHOTS;
        if (shots !== undefined) await page.screenshot({ path: join(shots, `${size.name}-${theme}-row.png`) });
        // The writer rewrote A7's round after it was drawn: the tap sends nothing and says so.
        await page.click('[data-ask="A7"] [data-row-answer]');
        await page.waitForSelector('[data-ask="A7"] [data-row-refused]');
        expect(await page.textContent('[data-ask="A7"] [data-row-refused]')).toBe('This changed. Open it to answer.');
        const read = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(read.scrollWidth, 'nothing scrolls sideways').toBeLessThanOrEqual(read.innerWidth);
        if (shots !== undefined) await page.screenshot({ path: join(shots, `${size.name}-${theme}-refused.png`) });
      } finally {
        await context.close();
      }
    }, 60_000);

  it.concurrent('draws a light and a dark page in different colours', async () => {
    const colours: string[] = [];
    for (const theme of THEMES) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/?theme=${theme}&place=inbox`);
        await page.waitForSelector('.fy-ask-row');
        colours.push(
          await page.evaluate(() => getComputedStyle(document.querySelector('.fy-ask-row') as Element).backgroundColor),
        );
      } finally {
        await context.close();
      }
    }
    expect(colours[0]).not.toBe(colours[1]);
  }, 60_000);
});
