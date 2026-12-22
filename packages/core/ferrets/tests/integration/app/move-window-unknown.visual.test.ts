/**
 * The move page's refusal for a window the daemon cannot read says so ("might be smaller", no numbers) under a title that does
 * not claim a smaller window, in the same four renders.
 *
 * The move page's "Context window: unknown" note in a real browser, light and dark, 1280 and 390: a model whose name states no
 * window reads "unknown" in the muted meta style (no guessed 200,000), at WCAG AA (4.5:1), without overflowing the page.
 *
 * Fake data, no network (`fixtures/move-window-unknown-scene.tsx`). Set `FY_MOVE_WINDOW_UNKNOWN_SHOTS_DIR` to keep PNGs.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, COLOUR_TOOLS, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_MOVE_WINDOW_UNKNOWN_SHOTS_DIR ?? '';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-move-window-unknown-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/move-window-unknown-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS_GRID = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const VARIANTS = cells(VARIANTS_GRID);

for (const variant of VARIANTS)
  describe(`Move page window note ${variant.name}`, () => {
    it.concurrent('shows "Context window: unknown" in the muted meta style, readable at AA, without overflowing the page', async () => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        colorScheme: variant.scheme,
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(10_000);
      try {
        await tab.goto(`${server?.url.origin ?? ''}/?style=studio&palette=studio&mode=${variant.scheme}`);
        await tab.waitForSelector('[data-account="codex-auto-atomi"]');
        await tab.evaluate(async () => await document.fonts.ready);
        await tab.evaluate(COLOUR_TOOLS);
        await tab.click('[data-account="codex-auto-atomi"]');
        await tab.fill('input[list]', 'gpt-5.6-terra');
        await tab.waitForSelector('[data-testid="move-window-unknown"]');
        const found = await tab.evaluate(() => {
          const element = document.querySelector<HTMLElement>('[data-testid="move-window-unknown"]') as HTMLElement;
          const { backdrop, over, ratio, rgba } = (
            window as unknown as {
              __colour: {
                backdrop: (e: HTMLElement) => [number, number, number];
                over: (t: readonly number[], b: readonly number[]) => [number, number, number];
                ratio: (a: readonly number[], b: readonly number[]) => number;
                rgba: (c: string) => [number, number, number, number];
              };
            }
          ).__colour;
          const bg = backdrop(element);
          const ink = rgba(getComputedStyle(element).color);
          return {
            text: element.textContent ?? '',
            ratio: ratio(over(ink, [...bg, 1]), bg),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}.png`), fullPage: true });
        expect(found.text).toContain('Context window: unknown here');
        expect(found.text).not.toContain('200,000');
        expect(found.ratio).toBeGreaterThanOrEqual(4.5);
        expect(found.overflow).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    });
  });

for (const variant of VARIANTS)
  describe(`Move page unknown-window refusal ${variant.name}`, () => {
    it.concurrent('says the window cannot be read, with no numbers, and does not overflow the page', async () => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        colorScheme: variant.scheme,
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(10_000);
      try {
        await tab.goto(
          `${server?.url.origin ?? ''}/?style=studio&palette=studio&mode=${variant.scheme}&refuse=unknown`,
        );
        await tab.waitForSelector('[data-account="codex-auto-atomi"]');
        await tab.evaluate(async () => await document.fonts.ready);
        await tab.click('[data-account="codex-auto-atomi"]');
        await tab.fill('input[list]', 'gpt-5.6-terra');
        await tab.evaluate(() =>
          document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
        );
        await tab.click('text=Relaunch on selected runtime');
        await tab.waitForSelector('[role="alert"]');
        const found = await tab.evaluate(() => ({
          text: document.body.textContent ?? '',
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }));
        if (shotsDir !== '')
          await tab.screenshot({ path: join(shotsDir, `refused-${variant.name}.png`), fullPage: true });
        expect(found.text).toContain('The daemon couldn’t read the new context window');
        expect(found.text).toContain("The new model's window can't be read, so it might be smaller");
        expect(found.text).not.toContain('smaller context window');
        expect(found.overflow).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    });
  });
