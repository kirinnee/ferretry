/**
 * THE AGENDA SETTINGS TAB's own layout in a real browser over fake data (the in-shell cases, which prove the columns follow
 * the panel, are in `packages/app/tests/integration/settings-shell.visual.test.ts`), at 1280 and 390 wide, light and dark (r10 S8):
 *
 *  - the five kinds are a grid of compact tiles (three across wide, one on a phone), one line each;
 *  - quiet hours is one row, and turning it on puts From / To on that row without moving anything above it;
 *  - nothing scrolls sideways.
 *
 * Set `FY_AGENDA_SETTINGS_SHOTS_DIR` to keep `<viewport>-<scheme>-<off|on>.png`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm as removeTree } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_AGENDA_SETTINGS_SHOTS_DIR ?? '';

let browser: Browser;
let built = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'ferretry-agenda-settings-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', built, '--entry', 'fixtures/agenda-settings-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the agenda settings scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  { name: '1280', width: 1_280, height: 640, phone: false, columns: 3 },
  { name: '768', width: 768, height: 800, phone: false, columns: 2 },
  { name: '390', width: 390, height: 844, phone: true, columns: 1 },
] as const;
/** Width x scheme: the default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. */
const CELLS = cells(VARIANTS.flatMap(variant => (['light', 'dark'] as const).map(scheme => ({ ...variant, scheme }))));

describe('The Agenda settings tab', () => {
  for (const { scheme, ...variant } of CELLS)
    it.concurrent(`tiles the kinds and keeps quiet hours on one row (${variant.name}, ${scheme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        colorScheme: scheme,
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
        await page.goto(`${origin}/?theme=studio-${scheme}`);
        await page.waitForSelector('[role="switch"]');
        const tiles = await page.$$eval('fieldset [role="switch"]', nodes =>
          nodes.map(node => {
            const box = node.getBoundingClientRect();
            return { top: Math.round(box.top), width: box.width, height: box.height };
          }),
        );
        expect(tiles).toHaveLength(5);
        expect(new Set(tiles.map(tile => tile.top)).size).toBe(Math.ceil(5 / variant.columns));
        for (const tile of tiles) expect(tile.height, 'a tile is a compact pair of lines').toBeLessThan(80);
        // The last tile of an odd count takes the rest of its line (no orphan cell), so it alone may be wider.
        if (!variant.phone)
          for (const tile of tiles.slice(0, 4)) expect(tile.width, 'not full width').toBeLessThan(420);

        // The helper words (the intro, each tile's line, the quiet-hours hint) read at the settings body size (12px or more, the
        // 'cell' step or the 'ui' step the other tabs use) and stay AA (4.5:1) against the surface they sit on.
        const helpers = await page.evaluate(() => {
          const channels = (value: string): number[] => {
            const probe = document.createElement('canvas').getContext('2d');
            if (probe === null) return [0, 0, 0, 1];
            probe.clearRect(0, 0, 1, 1);
            probe.fillStyle = value;
            probe.fillRect(0, 0, 1, 1);
            const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
            return [r, g, b, a / 255];
          };
          const surface = (node: Element): number[] => {
            for (let at: Element | null = node; at !== null; at = at.parentElement) {
              const colour = channels(getComputedStyle(at).backgroundColor);
              if ((colour[3] ?? 0) > 0.99) return colour;
            }
            return [0, 0, 0, 1];
          };
          const luminance = (c: number[]): number => {
            const [r = 0, g = 0, b = 0] = c.slice(0, 3).map(v => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const nodes = [
            document.querySelector('section[aria-label="Notification filter"] > p'),
            ...document.querySelectorAll('fieldset [role="switch"] .min-w-0 > span:nth-of-type(2)'),
            document.querySelector('[data-quiet-hours-hint]'),
          ].filter((node): node is Element => node !== null);
          return nodes.map(node => {
            const style = getComputedStyle(node);
            const text = channels(style.color);
            const [a, b] = [luminance(text), luminance(surface(node))].sort((x, y) => y - x) as [number, number];
            return { size: Number.parseFloat(style.fontSize), contrast: (a + 0.05) / (b + 0.05) };
          });
        });
        expect(helpers).toHaveLength(7);
        for (const helper of helpers) {
          expect(helper.size, 'helper words use the settings body size').toBeGreaterThanOrEqual(12);
          expect(helper.contrast, 'helper words are AA').toBeGreaterThanOrEqual(4.5);
        }

        const rowTop = async (): Promise<number> =>
          await page.$eval('[data-quiet-hours-row]', node => node.getBoundingClientRect().top);
        const rowHeight = async (): Promise<number> =>
          await page.$eval('[data-quiet-hours-row]', node => node.getBoundingClientRect().height);
        const before = { top: await rowTop(), height: await rowHeight() };
        if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${variant.name}-${scheme}-off.png`) });

        await page.click('[data-quiet-hours-row] [role="switch"]');
        await page.waitForSelector('[data-quiet-hours-row] input[type="time"]');
        expect(await page.$$('[data-quiet-hours-row] input[type="time"]')).toHaveLength(2);
        await page.evaluate(async () => {
          await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => undefined)));
        });
        expect(await rowTop(), 'nothing above moves').toBe(before.top);
        if (!variant.phone) expect(await rowHeight(), 'one row, the same height on wide').toBe(before.height);
        if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${variant.name}-${scheme}-on.png`) });

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    }, 60_000);
});
