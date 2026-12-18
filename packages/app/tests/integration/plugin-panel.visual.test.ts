/**
 * A FETCHED PLUGIN'S PANEL ON THE FERRET PAGE, in a real browser: the real shell, the default layout and the stylesheet that
 * ships (`fixtures/frame-scene.tsx?fetched=1`), with the first side panel replaced by the SHIPPED walled frame running the
 * sample added plugin (`examples/plugins/hello-panel`) over a fake daemon port. No daemon, no network, fake data only.
 *
 * WHAT IS HELD: the half's text and its button read in the PAGE's font (the frame body, the text it drew and its button have the
 * page body's computed `font-family`) and in the page's own ink; the frame is inside the viewport and the page does not scroll
 * sideways, at 390 and 1280, light and dark. The ferret page puts the side pane in its own column wide and behind a tab on a
 * phone, so a plugin's panel never crushes the main column.
 *
 * Set `FY_PLUGIN_PANEL_SHOTS` to keep `fetched-panel-<width>-<mode>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const shots = process.env.FY_PLUGIN_PANEL_SHOTS ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const run = async (args: readonly string[]): Promise<string> => {
  const child = Bun.spawn([process.execPath, ...args], { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${args.join(' ')} failed (${code}):\n${stderr}\n${stdout}`);
  return stdout;
};

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-plugin-panel-'));
  const scene = join(directory, 'scene');
  const parts = join(directory, 'parts');
  const built = await run([
    sceneBuilder,
    '--out',
    scene,
    '--entry',
    resolve(import.meta.dir, 'fixtures/frame-scene.tsx'),
  ]);
  const manifest = JSON.parse(built.trim().split('\n').at(-1) as string) as { css: string; js: string };
  // The shipped frame page and the sample half, built the way the security test builds them.
  await run([resolve(import.meta.dir, '../../scripts/plugin-frame-test/build-scene.ts'), parts]);
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const frame = await readFile(join(parts, 'plugin-frame.html'), 'utf8');
  const half = await readFile(join(parts, 'hello-panel.js'), 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/hello-panel.js') return new Response(half, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/plugin-frame.html')
        return new Response(frame, {
          headers: {
            // What Cloudflare Pages sends for this path (`public/_headers`).
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  if (shots !== '') await mkdir(shots, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('a fetched plugin panel on the ferret page', () => {
  for (const viewport of VIEWPORTS)
    for (const mode of ['light', 'dark'] as const)
      it(`at ${viewport.name} in ${mode} reads in the page's font and ink and stays inside the window`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/d/ws/ferrets/zoe?theme=studio-${mode}&fetched=1&relay=0&header=modes`);
          await tab.waitForSelector('[data-chat]');
          // Wide: the side pane is its own column behind the toggle. Phone: the panes are tabs of the page's chip row, and the
          // panel (the Queue's place in the Work group) is one of them.
          if (!viewport.phone) await tab.click('[data-side-toggle]');
          if (viewport.phone) {
            // A phone shows the first few panes as chips and the rest behind "More tabs".
            await tab.click('[aria-label="More tabs"]');
            await tab.getByRole('menuitem', { name: /queue/i }).click();
          } else {
            await tab.click('[data-tab-group="Work"]');
            await tab.click('[data-phone-chip$="queue"]');
          }
          await tab.waitForSelector('[data-fetched-panel] iframe');
          const handle = await tab.$('[data-fetched-panel] iframe');
          const frame = await handle?.contentFrame();
          if (frame === null || frame === undefined) throw new Error('the frame never loaded');
          await frame.waitForSelector('.fy-num', { timeout: 15_000 });
          // The half draws its panel with the frame's own kit: wait for its height to be reported and settle.
          await tab.waitForFunction(
            () => (document.querySelector('[data-fetched-panel] iframe')?.getBoundingClientRect().height ?? 0) > 60,
          );

          const page = await tab.evaluate(() => ({
            font: getComputedStyle(document.body).fontFamily,
            scrollWidth: document.documentElement.scrollWidth,
          }));
          const framed = await frame.evaluate(() => ({
            body: getComputedStyle(document.body).fontFamily,
            text: getComputedStyle(document.querySelector('.fy-num') as Element).fontFamily,
            button: getComputedStyle(document.querySelector('button.fy-btn') as Element).fontFamily,
            ink: getComputedStyle(document.body).color,
          }));
          expect(framed.body, 'the frame body reads in the page font').toBe(page.font);
          expect(framed.text, 'the half’s text reads in the page font').toBe(page.font);
          expect(framed.button, 'the half’s button reads in the page font').toBe(page.font);
          const pageInk = await tab.evaluate(() => getComputedStyle(document.body).color);
          expect(framed.ink, 'the half reads in the page ink').toBe(pageInk);
          expect(page.scrollWidth, 'the page does not scroll sideways').toBeLessThanOrEqual(viewport.width);
          const box = await handle?.boundingBox();
          expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
          expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
          if (shots !== '') await tab.screenshot({ path: join(shots, `fetched-panel-${viewport.name}-${mode}.png`) });
        } finally {
          await context.close();
        }
      });
});
