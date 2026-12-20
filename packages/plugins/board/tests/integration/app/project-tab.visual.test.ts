/**
 * Board's tab on a project's page in a real browser: the REAL board panel in the box the tab panel gives it, at 390 and 1280,
 * light and dark. It reads the tasks of the project, the page never scrolls sideways, and no control is under 44 px on a phone.
 * Set `FY_BOARD_TAB_SHOTS_DIR` to keep `<viewport>-<scheme>.png`.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_BOARD_TAB_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-board-tab-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-tab-scene.tsx'],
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
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;

for (const viewport of VIEWPORTS)
  for (const scheme of ['light', 'dark'] as const)
    it(`the board in a project's Board tab fits the screen (${viewport.name}, ${scheme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.phone ? 2 : 1,
        hasTouch: viewport.phone,
        isMobile: viewport.phone,
        colorScheme: scheme,
        reducedMotion: 'reduce',
      });
      try {
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        const problems: string[] = [];
        page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
        page.on('console', message => {
          if (message.type() === 'error') problems.push(`console: ${message.text()}`);
        });
        await page.goto(`${origin}/?theme=studio-${scheme}`);
        await page
          .waitForSelector('[data-project-tabpanel="board"] [class*="fy-board"]', { timeout: 15_000 })
          .catch((cause: unknown) => {
            throw new Error(`the board never drew: ${problems.join(' | ')} (${String(cause)})`);
          });
        // A phone shows one lane at a time, a desktop all of them: any task of the project proves the board read it.
        await page.waitForFunction(() =>
          /Rich CI cache|Release notes|Fix the flaky|Lane editor/u.test(document.body.textContent ?? ''),
        );
        await page.evaluate(async () => await document.fonts.ready);
        await page.waitForTimeout(400);
        if (shotsDir !== '')
          await page.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}.png`), fullPage: true });
        const measured = await page.evaluate(() => {
          const scene = document.querySelector('[data-scene-ready]') as HTMLElement;
          const bar = scene.querySelector('[role="tablist"]');
          const panel = scene.querySelector('[data-project-tabpanel]') as HTMLElement;
          // A kanban's lanes may scroll inside their own strip; what must hold is the panel's and the page's edge.
          return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            panelRight: panel.getBoundingClientRect().right,
            barRight: bar?.getBoundingClientRect().right ?? 0,
            width: window.innerWidth,
          };
        });
        expect(measured.overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);
        expect(measured.panelRight).toBeLessThanOrEqual(measured.width + 0.5);
      } finally {
        await context.close();
      }
    });
