/**
 * The project page in a real browser, over fake data: the header facts, the "needs you" strip and the tabs, at 390 and
 * 1280 px, light and dark. Each view sits inside the screen (no sideways scroll; the tab bar may scroll inside itself),
 * every tab and strip button is a 44 px target. Set `FY_PROJECT_PAGE_SHOTS_DIR` to keep `<viewport>-<scheme>-<view>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PROJECT_PAGE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-project-page-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-page-scene.tsx'],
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

/** Each view: its query, what must be on screen first, and what the page must say. */
const VIEWS: Readonly<Record<string, { query: string; ready: string; says: string }>> = {
  board: { query: 'tab=board', ready: '[data-project-tabpanel="board"] section', says: 'Fix the flaky retry' },
  prs: { query: 'tab=prs', ready: '[data-project-tabpanel="prs"] section', says: 'PRs & CI' },
  ferrets: { query: 'tab=ferrets', ready: '[data-project-agents="ready"]', says: 'hayden' },
  files: { query: 'tab=files', ready: '[data-project-tabpanel="files"] section', says: 'Files' },
  runs: { query: 'tab=runs', ready: '[data-project-tabpanel="runs"] section', says: 'Runs' },
  more: { query: 'tab=more', ready: '[data-project-tabpanel="more"]', says: 'Provenance' },
  'failed-strip': { query: 'tab=board&needs=failed', ready: '[data-project-needs]', says: 'Couldn’t check PRs' },
  'asks-only': { query: 'tab=board&needs=asks', ready: '[data-project-needs]', says: '2 asks' },
  quiet: { query: 'tab=ferrets&needs=none', ready: '[data-project-agents="ready"]', says: 'nitroso' },
  'own-plugins-only': { query: 'plugins=none', ready: '[data-project-tabpanel="ferrets"]', says: 'Active ferrets' },
};

describe('the project page', () => {
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      for (const [name, view] of Object.entries(VIEWS)) {
        it(`${name} sits inside the screen with 44 px targets (${viewport.name}, ${scheme})`, async () => {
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
            await tab.goto(`${origin}/?theme=studio-${scheme}&${view.query}`);
            await tab.waitForSelector(view.ready, { timeout: 15_000 });
            await tab.waitForTimeout(300);
            const m = await tab.evaluate(() => {
              const scene = document.querySelector('[data-scene-ready]') as HTMLElement;
              const bar = scene.querySelector('[role="tablist"]');
              // The tab bar scrolls inside itself, so what it holds is measured by the bar's own edge, not by each tab.
              const widest = [...scene.querySelectorAll<HTMLElement>('*')]
                .filter(node => bar === null || !bar.contains(node) || node === bar)
                .reduce((right, node) => Math.max(right, node.getBoundingClientRect().right), 0);
              const smallTargets = [
                ...scene.querySelectorAll<HTMLElement>('[role="tab"], [data-project-need], [data-project-start]'),
              ]
                .map(node => ({ what: node.textContent?.trim() ?? '', height: node.getBoundingClientRect().height }))
                .filter(target => target.height < 43.5);
              return {
                text: scene.textContent ?? '',
                widest,
                viewportWidth: window.innerWidth,
                scrollWidth: document.documentElement.scrollWidth,
                tabs: [...scene.querySelectorAll('[role="tab"]')].map(node => node.textContent),
                selected: scene.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? null,
                strip: scene.querySelector('[data-project-needs]')?.textContent ?? null,
                facts: scene.querySelector('[data-project-facts]')?.textContent ?? '',
                smallTargets,
              };
            });
            expect(m.text).toContain(view.says);
            expect(m.widest).toBeLessThanOrEqual(m.viewportWidth + 0.5);
            expect(m.scrollWidth).toBeLessThanOrEqual(viewport.width);
            expect(m.smallTargets).toEqual([]);
            expect(m.facts).toContain('@fake-octo');
            expect(m.facts).toContain('zinc');
            expect(m.facts).toContain('active');
            if (name === 'board') {
              expect(m.tabs).toEqual(['Board', 'PRs', 'Ferrets', 'Files', 'Runs', 'More']);
              expect(m.selected).toBe('Board');
              expect(m.strip).toContain('2 asks');
              expect(m.strip).toContain('1 red check');
            }
            if (name === 'more') {
              // The links to screens that exist, each a 44 px target inside the screen.
              const links = await tab.evaluate(() =>
                [...document.querySelectorAll<HTMLElement>('[data-project-more-link]')].map(node => ({
                  id: node.dataset.projectMoreLink,
                  height: node.getBoundingClientRect().height,
                  right: node.getBoundingClientRect().right,
                })),
              );
              expect(links.map(link => link.id)).toEqual(['releases', 'issues', 'limits']);
              for (const link of links) {
                expect(link.height).toBeGreaterThanOrEqual(43.5);
                expect(link.right).toBeLessThanOrEqual(viewport.width);
              }
            }
            if (name === 'failed-strip') expect(m.strip).toContain('Couldn’t check PRs');
            if (name === 'quiet') expect(m.strip).toBeNull();
            if (name === 'own-plugins-only') expect(m.tabs).toEqual(['Ferrets', 'Files', 'More']);
            console.info(
              `[project-page] ${name} ${viewport.name} ${scheme}: widest ${m.widest.toFixed(1)} of ${m.viewportWidth}, scrollWidth ${m.scrollWidth}`,
            );
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${name}.png`), fullPage: true });
            if (shotsDir !== '' && name === 'more') {
              // The page scrolls inside its own box: shoot it scrolled to the "Elsewhere" links.
              await tab.evaluate(() =>
                document.querySelector('[data-project-more-links]')?.scrollIntoView({ block: 'center' }),
              );
              await tab.waitForTimeout(150);
              await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${name}-bottom.png`) });
            }
          } finally {
            await context.close();
          }
        });
      }
});
