/**
 * Add a login's Google Antigravity tile with its own sign-in panel drawn inside it, in a real browser over fake data
 * (`fixtures/other-tools-agy-scene.tsx`), at 1280 and 390 wide, light and dark. Set `FY_OTHER_TOOLS_SHOTS_DIR` to keep
 * `<viewport>-<theme>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_OTHER_TOOLS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-other-tools-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/other-tools-agy-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the other tools scene did not build (${code}):\n${stderr}\n${stdout}`);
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;
/** Each case: what the panel's own words show inside the tile. */
const CASES = [
  { name: 'idle', shows: '[data-antigravity-start]' },
  { name: 'awaiting', shows: '[data-antigravity-link]' },
  { name: 'signed-in', shows: '[data-antigravity-words]' },
] as const;

/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs every width x theme. */
const CELLS = cells(
  VIEWPORTS.flatMap(viewport =>
    THEMES.map(theme => ({
      viewport,
      theme,
      width: viewport.width,
      scheme: theme === 'studio-dark' ? 'dark' : 'light',
    })),
  ),
);

describe('Add a login: the Antigravity tile with its sign-in panel, in a browser', () => {
  for (const { viewport, theme } of CELLS)
    for (const item of CASES)
      it.concurrent(`${item.name} (${viewport.name}, ${theme})`, async () => {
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
          await tab.goto(`${origin}/?theme=${theme}&case=${item.name}`);
          // Antigravity is first-class: it is drawn on the page itself, with the "Other tools and API keys" fold left shut.
          expect(await tab.locator('[data-add-login-more]').getAttribute('open'), 'the fold is shut').toBeNull();
          const inside = tab.locator(`[data-other-tool="antigravity"] [data-other-tool-sign-in] ${item.shows}`);
          await inside.first().waitFor({ state: 'visible' });
          const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(overflow, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
          if (item.name === 'signed-in')
            expect(await tab.locator('[data-antigravity-sign-in="signed-in"]').count()).toBe(1);
          if (shotsDir !== '')
            await tab.screenshot({
              fullPage: true,
              path: join(shotsDir, `${viewport.name}-${theme}-${item.name}.png`),
            });
        } finally {
          await context.close();
        }
      });

  it.concurrent('draws no panel when none is placed (the runtime link stays)', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    try {
      await tab.goto(`${origin}/?case=none`);
      await tab.locator('[data-other-tool-action="antigravity"]').waitFor({ state: 'visible' });
      expect(await tab.locator('[data-antigravity-sign-in]').count()).toBe(0);
    } finally {
      await context.close();
    }
  });
});
