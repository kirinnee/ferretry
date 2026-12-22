/**
 * THE LOGINS STRIP UNDER THE COMPOSER stays ONE tidy row (B5-20 / B5-22), in a real browser over the owner's seven logins:
 *  - at the Galaxy Fold's three widths (344 folded, 412, 884 unfolded) the chips make one row — never a second — and no chip
 *    pokes out of the box;
 *  - what does not fit sits behind a "+N" button that opens a list;
 *  - one font, no monospace; no raw email; no "quota" script.
 *
 * Set `FY_QUOTA_STRIP_SHOTS_DIR` to keep `<width>-<theme>.png` (and `<width>-<theme>-more.png` with the list open).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_QUOTA_STRIP_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-quota-strip-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      join(packageRoot, 'fixtures/quota-strip-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the strip scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

// The box is the composer's status line: the viewport less the page's 16 px gutters.
const VIEWPORTS = [
  { name: '344', width: 344, height: 760, box: 312, phone: true },
  { name: '412', width: 412, height: 800, box: 380, phone: true },
  { name: '884', width: 884, height: 800, box: 852, phone: false },
] as const;
/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs every width x theme. */
const SAMPLED = cells(
  VIEWPORTS.flatMap(viewport =>
    (['studio-light', 'studio-dark'] as const).map(value => ({
      viewport,
      value,
      width: viewport.width,
      scheme: value.endsWith('dark') ? 'dark' : 'light',
    })),
  ),
);
const VIEWPORTS_RUN = VIEWPORTS.filter(viewport => SAMPLED.some(cell => cell.viewport === viewport));
const valuesFor = (viewport: (typeof VIEWPORTS)[number]) =>
  SAMPLED.filter(cell => cell.viewport === viewport).map(cell => cell.value);

for (const viewport of VIEWPORTS_RUN)
  for (const theme of valuesFor(viewport))
    describe(`the logins strip at ${viewport.name} (${theme})`, () => {
      it('is one row of chips, each inside the box, with the rest behind +N', async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
          colorScheme: theme === 'studio-dark' ? 'dark' : 'light',
        });
        try {
          const tab = await context.newPage();
          await tab.goto(`${server?.url.origin}/?theme=${theme}&w=${viewport.box}`);
          await tab.waitForSelector('[data-quota-readout] .fy-login-chip');
          await settled(tab);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}.png`) });
          const reading = await tab.evaluate(() => {
            const box = (document.querySelector('[data-strip-box]') as HTMLElement).getBoundingClientRect();
            const shown = [
              ...document.querySelectorAll<HTMLElement>('.fy-login-strip__row > .fy-login-chip:not([data-hidden])'),
            ];
            const rects = shown.map(chip => chip.getBoundingClientRect());
            const strip = document.querySelector('[data-quota-readout]') as HTMLElement;
            const fonts = new Set(
              [...document.querySelectorAll('.fy-login-chip, .fy-login-chip *')].map(
                node => getComputedStyle(node).fontFamily,
              ),
            );
            return {
              shown: shown.length,
              tops: [...new Set(rects.map(rect => Math.round(rect.top)))],
              overflow: rects.some(rect => rect.right > box.right + 0.5),
              more: document.querySelector('[data-quota-more]')?.textContent?.trim() ?? '',
              height: strip.getBoundingClientRect().height,
              fonts: [...fonts],
              text: strip.textContent ?? '',
            };
          });
          expect(reading.shown).toBeGreaterThan(0);
          expect(reading.tops, 'every shown chip is on one line').toHaveLength(1);
          expect(reading.overflow, 'no chip pokes out of the box').toBe(false);
          expect(reading.height, 'the strip is one chip tall').toBeLessThan(40);
          expect(reading.fonts, 'one font for the whole strip').toHaveLength(1);
          expect(reading.fonts[0]?.toLowerCase(), 'not monospace').not.toContain('mono');
          expect(reading.text).not.toContain('@');
          expect(reading.text).not.toContain('quota');
          if (viewport.name === '884')
            expect(reading.shown, 'a roomy box shows several chips').toBeGreaterThanOrEqual(3);
          expect(reading.more, 'eight logins never fit one row: the rest are behind +N').toMatch(/^\+\d/u);
          if (viewport.name === '344') {
            await tab.click('[data-quota-more]');
            await tab.waitForSelector('[data-quota-more-list]');
            if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-more.png`) });
            const list = await tab.evaluate(() => {
              const rect = (document.querySelector('[data-quota-more-list]') as HTMLElement).getBoundingClientRect();
              return { left: rect.left, right: rect.right, top: rect.top, width: window.innerWidth };
            });
            expect(list.left, 'the list is inside the window').toBeGreaterThanOrEqual(0);
            expect(list.right).toBeLessThanOrEqual(list.width);
            expect(list.top).toBeGreaterThanOrEqual(0);
          }
        } finally {
          await context.close();
        }
      });
    });
