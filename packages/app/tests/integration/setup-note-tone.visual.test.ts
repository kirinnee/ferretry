/**
 * A SETUP NOTE'S TONE reaches its edge in a real browser (`fixtures/setup-note-scene.tsx`). The note is a `.kt-panel`, whose
 * own rule sets a neutral border, so a tone class that does not outrank it draws a grey edge on a "warn" note (U-4). Each
 * tone's edge must be the tone's own token; the neutral `pend` note keeps the panel's edge.
 *
 * Set `FY_SETUP_NOTE_SHOTS_DIR` to keep `<viewport>-<mode>.png` (1280 and 390, light and dark).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SETUP_NOTE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-setup-note-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/setup-note-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the setup note scene did not build (${code}):\n${stderr}\n${stdout}`);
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 700, phone: false, mode: 'light' },
  { name: '1280-dark', width: 1_280, height: 700, phone: false, mode: 'dark' },
  { name: '390-light', width: 390, height: 700, phone: true, mode: 'light' },
  { name: '390-dark', width: 390, height: 700, phone: true, mode: 'dark' },
] as const;

describe('a setup note on a panel', () => {
  for (const variant of VARIANTS) {
    it(`should draw each tone's own edge at ${variant.name}`, async () => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
        colorScheme: variant.mode,
      });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        const problems: string[] = [];
        tab.on('pageerror', error => problems.push(error.message));
        await tab.goto(`${origin}/?style=studio&palette=studio&mode=${variant.mode}`);
        await tab.waitForSelector('[data-setup-note="warn"]');
        await tab.evaluate(async () => await document.fonts.ready);
        const seen = await tab.evaluate(() => {
          const edge = (selector: string): string =>
            getComputedStyle(document.querySelector(selector) as HTMLElement).borderTopColor;
          const token = (tone: string): string =>
            getComputedStyle(document.querySelector(`[data-probe="${tone}"]`) as HTMLElement).color;
          return {
            plain: edge('[data-plain-panel]'),
            pend: edge('[data-setup-note="pend"]'),
            ok: { edge: edge('[data-setup-note="ok"]'), token: token('ok') },
            warn: { edge: edge('[data-setup-note="warn"]'), token: token('warn') },
            err: { edge: edge('[data-setup-note="err"]'), token: token('err') },
            pageWide: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          };
        });
        expect(seen.ok.edge).toBe(seen.ok.token);
        expect(seen.warn.edge).toBe(seen.warn.token);
        expect(seen.err.edge).toBe(seen.err.token);
        expect(seen.warn.edge).not.toBe(seen.plain);
        expect(seen.pend).toBe(seen.plain);
        expect(seen.pageWide).toBeLessThanOrEqual(seen.innerWidth);
        expect(problems).toEqual([]);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}.png`), fullPage: true });
      } finally {
        await context.close();
      }
    });
  }
});
