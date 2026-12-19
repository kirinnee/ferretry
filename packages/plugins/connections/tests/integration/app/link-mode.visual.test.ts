/**
 * THE SLOW-CONNECTION INDICATOR AND ITS STATUS LINE IN A REAL BROWSER over fake data (`fixtures/link-mode-scene.tsx`): a run
 * of slow round trips turns the mode on by itself and a small icon appears in the top bar; a tap opens the measured reason
 * inside the screen, Escape closes it; fast round trips turn it off. Nothing scrolls sideways at phone width, and the icon
 * is a real touch target.
 *
 * Set `FY_LINK_MODE_SHOTS_DIR` to keep the pictures (1280 and 390, light and dark).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_LINK_MODE_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-link-mode-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/link-mode-scene.tsx'],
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
  if (code !== 0) throw new Error(`the link-mode scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 480_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '884', width: 884, height: 1_000, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;

describe('the slow-connection indicator and its status line', () => {
  for (const viewport of VIEWPORTS)
    for (const theme of THEMES)
      it(`turns on from slow round trips, opens its reason on tap, and turns off from fast ones (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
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
          await tab.goto(`${origin}/?theme=${theme}`);
          await tab.locator('[data-link-mode-status]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-link-indicator]').count()).toBe(0);
          expect(await tab.locator('[data-link-mode-status]').innerText()).toContain('Not saving data now');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `normal-${viewport.name}-${theme}.png`) });

          // Eight slow pings, five seconds apart: 30 s of a 1.5 s round trip.
          await tab.evaluate(() => {
            for (let i = 0; i < 8; i += 1) (window as unknown as { __feed: (ms: number) => void }).__feed(1_500);
          });
          const icon = tab.getByRole('button', { name: 'Slow connection: saving data. Show why' });
          await icon.waitFor({ state: 'visible' });
          // An icon in the bar, not a full-width line: a 44 px touch target and no words until it is tapped.
          const box = await icon.boundingBox();
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
          expect(box?.width ?? 0).toBeLessThanOrEqual(48);
          expect(await tab.locator('[data-link-indicator-panel]').count()).toBe(0);
          expect(await tab.locator('[data-link-mode-status]').innerText()).toContain('Saving data now');
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `saver-${viewport.name}-${theme}.png`) });

          // A tap opens the reason, inside the screen; Escape closes it and focus is back on the icon.
          await icon.click();
          const panel = tab.locator('[data-link-indicator-panel]');
          await panel.waitFor({ state: 'visible' });
          expect(await panel.innerText()).toContain('Slow connection: saving data.');
          // ONE LINE at every width: the panel is a single row, one text line tall, with the (i) beside it.
          const lineBox = await panel.locator('[data-link-indicator-line] p').boundingBox();
          const lineHeight = await panel
            .locator('[data-link-indicator-line] p')
            .evaluate(node => Number.parseFloat(getComputedStyle(node).lineHeight));
          expect(lineBox?.height ?? 999).toBeLessThanOrEqual(lineHeight + 1);
          expect((await panel.boundingBox())?.height ?? 999).toBeLessThanOrEqual(48);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `line-${viewport.name}-${theme}.png`) });
          await panel.locator('[data-link-indicator-info]').click();
          expect(await panel.locator('[data-link-indicator-detail]').innerText()).toContain(
            'Voice stays on the machine',
          );
          expect(await tab.locator('[data-link-indicator-why]').innerText()).toBe(
            'Shown because replies take about 1.5\u00a0s.',
          );
          const panelBox = await panel.boundingBox();
          expect(panelBox?.x ?? -1).toBeGreaterThanOrEqual(0);
          expect((panelBox?.x ?? 0) + (panelBox?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `open-${viewport.name}-${theme}.png`) });
          await tab.keyboard.press('Escape');
          await panel.waitFor({ state: 'detached' });
          expect(await icon.evaluate(node => node === document.activeElement)).toBe(true);

          // Two and a half minutes of fast round trips: the mode turns itself off, and the icon goes.
          await tab.evaluate(() => {
            for (let i = 0; i < 31; i += 1) (window as unknown as { __feed: (ms: number) => void }).__feed(50);
          });
          await tab.locator('[data-link-indicator]').waitFor({ state: 'detached' });
          expect(await tab.locator('[data-link-mode-status]').innerText()).toContain('Not saving data now');
        } finally {
          await context.close();
        }
      });
});

describe('Hide for this visit and a new outage', () => {
  for (const viewport of VIEWPORTS)
    for (const theme of THEMES)
      it(`a new outage brings back a hidden icon; drops of the same outage do not (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        const drop = (afterSeconds: number): Promise<void> =>
          tab.evaluate(
            seconds => (window as unknown as { __drop: (after: number) => void }).__drop(seconds),
            afterSeconds,
          );
        const icon = tab.getByRole('button', { name: 'Slow connection: saving data. Show why' });
        const hide = async (): Promise<void> => {
          await icon.click();
          await tab.locator('[data-link-indicator-info]').click();
          await tab.locator('[data-link-indicator-hide]').click();
          await tab.locator('[data-link-indicator]').waitFor({ state: 'detached' });
        };
        try {
          await tab.goto(`${origin}/?theme=${theme}`);
          await tab.locator('[data-link-mode-status]').waitFor({ state: 'visible' });
          // Two cuts a minute apart: two outages, so the mode is on and the icon shows.
          await drop(1);
          await drop(60);
          await icon.waitFor({ state: 'visible' });
          await hide();
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `hidden-${viewport.name}-${theme}.png`) });

          // A cut two seconds after the first is the same outage: still hidden.
          await drop(2);
          expect(await tab.locator('[data-link-indicator]').count()).toBe(0);

          // A cut a minute later is a new outage: the icon is back, and the mode never went off in between.
          await drop(60);
          await icon.waitFor({ state: 'visible' });
          expect(await tab.locator('[data-link-mode-status]').innerText()).toContain('Saving data now');
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `back-${viewport.name}-${theme}.png`) });

          // Hidden again, and quiet again until the next new outage.
          await hide();
          await drop(1);
          expect(await tab.locator('[data-link-indicator]').count()).toBe(0);
        } finally {
          await context.close();
        }
      });
});
