/**
 * Archiving in a real browser, over fake data: the list with a project set aside (muted card, chip, "Archived" filter), the
 * Archive section and its cleanup offer, an archived project's page line, "Bring back <name>'s board" and the "deleted" page.
 * Each at 390 and 1280 px, light and dark: inside the viewport, no sideways scroll. Set `FY_ARCHIVE_SHOTS_DIR` to keep
 * `<viewport>-<scheme>-<view>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ARCHIVE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-archive-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/archive-scene.tsx'],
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
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

/** Each view's own marker: what must be on screen before the page is judged, and what it must say. */
const VIEWS: Readonly<Record<string, { ready: string; says: string }>> = {
  list: { ready: '[data-projects-filter-archived]', says: 'Archived (1)' },
  archived: { ready: '[data-project-archived-chip]', says: 'old-docs' },
  ask: { ready: '[data-archive-cleanup]', says: 'merged pull request' },
  'ask-pending': { ready: '[data-archive-count-pending]', says: 'Checking running ferrets' },
  'archived-section': { ready: '[data-unarchive]', says: 'is archived' },
  banner: { ready: '[data-project-archived]', says: 'read-only' },
  offer: { ready: '[data-bring-back]', says: 'old-board' },
  gone: { ready: '[data-project-detail="gone"]', says: 'never used again' },
};

describe('archiving a project', () => {
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      for (const [name, view] of Object.entries(VIEWS)) {
        it(`${name} sits inside the screen, readable (${viewport.name}, ${scheme})`, async () => {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: scheme,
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
            await tab.goto(`${origin}/?theme=studio-${scheme}&view=${name}`);
            await tab.waitForSelector(view.ready, { timeout: 15_000 });
            await tab.waitForTimeout(300);
            const m = await tab.evaluate(() => {
              const scene = document.querySelector('[data-scene-ready]') as HTMLElement;
              const widest = [...scene.querySelectorAll<HTMLElement>('*')].reduce(
                (right, node) => Math.max(right, node.getBoundingClientRect().right),
                0,
              );
              return {
                text: scene.textContent ?? '',
                widest,
                viewportWidth: window.innerWidth,
                scrollWidth: document.documentElement.scrollWidth,
              };
            });
            expect(m.text).toContain(view.says);
            expect(m.widest).toBeLessThanOrEqual(m.viewportWidth + 0.5);
            expect(m.scrollWidth).toBeLessThanOrEqual(viewport.width);
            console.info(
              `[archive] ${name} ${viewport.name} ${scheme}: widest ${m.widest.toFixed(1)} of ${m.viewportWidth}, scrollWidth ${m.scrollWidth}`,
            );
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${name}.png`), fullPage: true });
          } finally {
            await context.close();
          }
        });
      }
});
