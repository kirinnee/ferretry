/**
 * THE CONSOLE DRAWS DIM TEXT DIM (SGR 2), in a real browser over a fake pane (`fixtures/console-pane-scene.tsx`, the real `ConsoleSurface`).
 *
 * Claude Code writes the suggested next prompt as dim ghost text in its composer. The Console used to draw a capture with no codes at all,
 * so "(voice mode on) Stop" looked like text the person had typed and was stuck there. A dim run now reads fainter than typed text, and still
 * meets the 4.5:1 contrast of reading text, in light and dark, on a phone and on a desktop.
 *
 * Set `FY_CONSOLE_DIM_SHOTS_DIR` to keep `<variant>-ink.png` (this build) and `<variant>-plain.png` (the capture without codes, which is
 * what the Console drew before: the same pixels the old code produced).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_CONSOLE_DIM_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-console-dim-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/console-pane-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the console scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg" style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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

const GRID = [
  { name: '390-light', w: 358, h: 360, scheme: 'light', scale: 2 },
  { name: '390-dark', w: 358, h: 360, scheme: 'dark', scale: 2 },
  { name: '1280-light', w: 640, h: 360, scheme: 'light', scale: 1 },
  { name: '1280-dark', w: 640, h: 360, scheme: 'dark', scale: 1 },
] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const VARIANTS = cells(GRID.map(row => ({ ...row, width: row.w })));

interface Reading {
  readonly dimmed: readonly string[];
  readonly dimColor: string;
  readonly typedColor: string;
  readonly background: string;
}

/** Relative luminance of a `rgb(…)` / `color(srgb …)` value as Chromium serialises a computed colour. */
const luminance = (css: string): number => {
  const numbers = (css.match(/-?\d*\.?\d+/gu) ?? []).map(Number);
  const channels = css.startsWith('color(') ? numbers.slice(0, 3) : numbers.slice(0, 3).map(value => value / 255);
  const [r = 0, g = 0, b = 0] = channels.map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('the Console over a pane holding a dim suggested prompt', () => {
  for (const variant of VARIANTS) {
    for (const mode of ['ink', 'plain'] as const) {
      it(`${variant.name} ${mode}: dim text is fainter than typed text and still readable`, async () => {
        const context = await browser.newContext({
          viewport: { width: variant.w, height: variant.h },
          colorScheme: variant.scheme,
          deviceScaleFactor: variant.scale,
        });
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        try {
          await tab.goto(
            `${server?.url.origin}/?theme=studio-${variant.scheme}&w=${variant.w}&h=${variant.h}&dim=${mode}`,
          );
          await tab.waitForFunction(() => '__console' in window);
          await settled(tab);
          const reading = await tab.evaluate((): Reading => {
            const pre = document.querySelector('[data-testid="terminal-snapshot-scroller"] pre') as HTMLElement;
            const dimmed = [...pre.querySelectorAll<HTMLElement>('[data-terminal-dim]')];
            const scroller = pre.parentElement?.parentElement as HTMLElement;
            return {
              dimmed: dimmed.map(node => node.textContent ?? ''),
              dimColor: dimmed[0] === undefined ? '' : getComputedStyle(dimmed[0]).color,
              typedColor: getComputedStyle(pre).color,
              background: getComputedStyle(scroller).backgroundColor,
            };
          });
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${mode}.png`) });
          if (mode === 'plain') {
            expect(reading.dimmed, 'a capture with no codes has nothing dim').toEqual([]);
            return;
          }
          expect(reading.dimmed).toEqual(['(voice mode on) Stop', 'run the tests']);
          const dimContrast = contrast(reading.dimColor, reading.background);
          const typedContrast = contrast(reading.typedColor, reading.background);
          expect(dimContrast, `dim text is fainter than typed: ${JSON.stringify(reading)}`).toBeLessThan(typedContrast);
          expect(dimContrast, `dim text stays readable: ${JSON.stringify(reading)}`).toBeGreaterThanOrEqual(4.5);
        } finally {
          await context.close();
        }
      });
    }
  }
});
