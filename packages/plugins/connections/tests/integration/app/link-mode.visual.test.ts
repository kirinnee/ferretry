/**
 * THE SLOW-CONNECTION BANNER AND ITS SWITCH IN A REAL BROWSER over fake data (`fixtures/link-mode-scene.tsx`): a run of slow
 * round trips turns the mode on by itself and the banner appears with its link; the switch turns it off; nothing scrolls
 * sideways at phone width, and the link is a real touch target.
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
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;

describe('the slow-connection banner and its switch', () => {
  for (const viewport of VIEWPORTS)
    for (const theme of THEMES)
      it(`turns on from slow round trips, links to the switch, and turns off (${viewport.name}, ${theme})`, async () => {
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
          await tab.locator('[data-link-mode-toggle]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-link-banner]').count()).toBe(0);
          expect(await tab.locator('[data-link-mode-status]').innerText()).toContain('Not saving data now');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `normal-${viewport.name}-${theme}.png`) });

          // Seven slow pings, five seconds apart: 30 s of a 1.5 s round trip.
          await tab.evaluate(() => {
            for (let i = 0; i < 8; i += 1) (window as unknown as { __feed: (ms: number) => void }).__feed(1_500);
          });
          const banner = tab.locator('[data-link-banner]');
          await banner.waitFor({ state: 'visible' });
          expect(await banner.innerText()).toContain('Slow connection: saving data. Text first, voice on this phone.');
          expect(await tab.locator('[data-link-mode-status]').innerText()).toContain('this link looks slow');
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          const link = tab.locator('[data-link-banner-link]');
          expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `saver-${viewport.name}-${theme}.png`) });

          await link.click();
          expect(await tab.evaluate(() => (window as unknown as { __navigated: string[] }).__navigated)).toEqual([
            '/d/d1/settings/device',
          ]);

          // The person turns it off: the banner goes though the detector still says slow.
          await tab.locator('[data-link-mode-option="off"]').click();
          await tab.locator('[data-link-banner]').waitFor({ state: 'detached' });
          expect(await tab.locator('[data-link-mode-status]').innerText()).toContain('you turned it off');
          await tab.locator('[data-link-mode-option="on"]').click();
          await tab.locator('[data-link-banner]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-link-mode-option="on"] input').isChecked()).toBe(true);
          // Let the card's colour transition finish before the picture is taken.
          await tab.waitForTimeout(500);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `forced-${viewport.name}-${theme}.png`) });
        } finally {
          await context.close();
        }
      });
});
