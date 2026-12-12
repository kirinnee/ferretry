/**
 * THE ASK PAGE'S ANSWER BUTTONS in a real browser (B5-24): a ferret's option label can be a whole sentence, so on a 390 px
 * phone a long answer wraps inside the screen, idle and while it is working (its spinner sits in the icon slot), and nothing
 * scrolls sideways. The buttons are the design-system `Button` (no wrapping, a fixed height) under `ask-list.css`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm as removeTree } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

const packageRoot = import.meta.dir;

let browser: Browser;
let built = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'ferretry-ask-answers-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', built, '--entry', 'fixtures/ask-answers-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the ask answers scene did not build (${code}):\n${stderr}\n${stdout}`);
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

const VARIANTS = [
  { name: '1280', width: 1_280, height: 700, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('The ask page answer buttons', () => {
  for (const variant of VARIANTS)
    for (const busy of [false, true])
      it(`wrap a long answer inside the screen (${variant.name}, ${busy ? 'busy' : 'idle'})`, async () => {
        const context = await browser.newContext({
          viewport: { width: variant.width, height: variant.height },
          deviceScaleFactor: variant.phone ? 2 : 1,
          hasTouch: variant.phone,
          isMobile: variant.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        try {
          await page.goto(`${origin}/?theme=studio-light${busy ? '&busy=1' : ''}`);
          await page.waitForSelector('.fy-ask-page__answers button');
          const read = await page.evaluate(() => {
            const boxes = [
              ...document.querySelectorAll('.fy-ask-page__answers button, .fy-ask-page__tools button'),
            ].map(node => {
              const box = node.getBoundingClientRect();
              return { right: box.right, left: box.left, height: box.height, text: node.textContent ?? '' };
            });
            return {
              boxes,
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
              busyMarks: document.querySelectorAll('.fy-ask-page__answers button[aria-busy="true"]').length,
            };
          });
          expect(read.boxes).toHaveLength(6);
          expect(read.scrollWidth, 'nothing scrolls sideways').toBeLessThanOrEqual(read.innerWidth);
          for (const box of read.boxes) {
            expect(box.left).toBeGreaterThanOrEqual(0);
            expect(box.right, `"${box.text}" stays inside the screen`).toBeLessThanOrEqual(read.innerWidth);
          }
          const long = read.boxes[0];
          expect(long?.height ?? 0, 'the long answer wraps onto more than one line on a phone').toBeGreaterThan(
            variant.phone ? 60 : 0,
          );
          expect(read.busyMarks).toBe(busy ? 1 : 0);
        } finally {
          await context.close();
        }
      }, 60_000);
});
