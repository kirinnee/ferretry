/**
 * A PLUGIN'S ROWS IN A FERRET'S MENU, in a real browser over fake data (`fixtures/ferret-plugin-menu-scene.tsx`): the real
 * Actions menu draws the plugin's `ferret` rows under the app's own "From plugins" heading with the plugin's id on each, a row
 * meant for a task is not drawn, a tap tells the plugin only which ferret, and nothing sideways-scrolls at 390 or 1280.
 *
 * Set `FY_FERRET_PLUGIN_MENU_SHOTS_DIR` to keep `<viewport>-<theme>.png` (1280 and 390, light and dark).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_FERRET_PLUGIN_MENU_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-ferret-plugin-menu-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/ferret-plugin-menu-scene.tsx'],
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
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const VARIANTS = cells(VARIANTS_GRID);

describe('a ferret’s menu with a plugin’s rows', () => {
  for (const variant of VARIANTS) {
    it.concurrent(`${variant.name}: the rows sit under "From plugins" with the plugin named, a tap names only the ferret, nothing scrolls sideways`, async () => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
        colorScheme: variant.scheme,
      });
      const tab = await context.newPage();
      const problems: string[] = [];
      tab.on('pageerror', error => problems.push(error.message));
      await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}`);
      try {
        await tab.waitForSelector('[data-ferret-action-item="plugin:notes:pin"]', { timeout: 10_000 });
      } catch (error) {
        throw new Error(`the menu did not draw: ${String(error)}\n${problems.join('\n')}`);
      }
      const text = (await tab.textContent('[data-scene]')) ?? '';
      expect(text).toContain('From plugins');
      expect(text).toContain('Pin to my notes');
      expect(text).toContain('Share a summary');
      expect(text).not.toContain('Not for a ferret');
      expect(await tab.textContent('[data-ferret-action-item="plugin:notes:pin"]')).toContain('notes');
      const scroll = await tab.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(scroll, 'no sideways scroll').toBeLessThanOrEqual(0);
      const box = await tab.locator('[data-ferret-action-item="plugin:notes:pin"]').boundingBox();
      if (variant.phone) expect(box?.height ?? 0, 'a 44 px target').toBeGreaterThanOrEqual(43.5);
      if (shotsDir !== '')
        await tab.screenshot({ path: join(shotsDir, `${variant.name}.jpg`), quality: 60, type: 'jpeg' });
      await tab.click('[data-ferret-action-item="plugin:notes:pin"]');
      expect(await tab.evaluate(() => (window as unknown as { fySelected: unknown[] }).fySelected)).toEqual([
        ['alpha', 'notes', 'pin', 'f-ora'],
      ]);
      await context.close();
    });
  }
});
