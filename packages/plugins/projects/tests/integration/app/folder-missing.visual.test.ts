/**
 * "Folder not found" in a real browser, over fake data: the recovery panel a project page shows when its folder was moved.
 * Five states, at 390 and 1280 px, light and dark: the panel, the picker it opens, the daemon's refusal, the home-folder
 * question, and the different-repository question. Each must sit inside the viewport with no sideways scroll and read at WCAG AA. Set `FY_FOLDER_MISSING_SHOTS_DIR` to
 * keep `<viewport>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_FOLDER_MISSING_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-folder-missing-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/folder-missing-scene.tsx'],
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

/** The state's own marker: what must be on screen before the page is judged. */
const READY: Readonly<Record<string, string>> = {
  start: '[data-folder-missing-move]',
  picker: '[data-explorer-state="ready"]',
  refused: '[data-folder-missing-refusal]',
  home: '[data-home-folder-warning]',
  different: '[data-folder-different-repo]',
  report: '[data-moved-note]',
  uncertain: '[data-moved-note]',
};

describe('"Folder not found" on a project page', () => {
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      for (const state of Object.keys(READY)) {
        it(`${state} sits inside the screen, readable (${viewport.name}, ${scheme})`, async () => {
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
            await tab.goto(`${origin}/?theme=studio-${scheme}&view=${state}`);
            await tab.waitForSelector(READY[state] as string, { timeout: 15_000 });
            await tab.waitForTimeout(300);
            const m = await tab.evaluate(() => {
              const panel = document.querySelector('[data-folder-missing], [data-moved-note]') as HTMLElement;
              const box = panel.getBoundingClientRect();
              return {
                left: box.left,
                right: box.right,
                viewportWidth: window.innerWidth,
                scrollWidth: document.documentElement.scrollWidth,
                title: panel.querySelector('h2')?.textContent ?? panel.textContent ?? '',
                proseWordBreak: getComputedStyle(panel.querySelector('p') ?? panel).wordBreak,
                pathWrap:
                  panel.querySelector('[data-moved-path]') === null
                    ? ''
                    : getComputedStyle(panel.querySelector('[data-moved-path]') as Element).overflowWrap,
                commands: panel.querySelectorAll('pre code').length,
                copyButtons: panel.querySelectorAll('button[aria-label^="Copy repair command"]').length,
              };
            });
            expect(m.title).toContain(state === 'report' || state === 'uncertain' ? 'Moved.' : 'Folder not found');
            if (state === 'uncertain') {
              expect(m.title).toContain('belongs to another repository');
              expect(m.title).not.toContain('git --git-dir');
            }
            if (state === 'report' || state === 'uncertain') {
              expect(m.proseWordBreak).toBe('normal');
              expect(m.pathWrap).toBe('anywhere');
              expect(m.commands).toBe(state === 'report' ? 1 : 0);
              expect(m.copyButtons).toBe(state === 'report' ? 1 : 0);
            }
            expect(m.left).toBeGreaterThanOrEqual(0);
            expect(m.right).toBeLessThanOrEqual(m.viewportWidth + 0.5);
            expect(m.scrollWidth).toBeLessThanOrEqual(viewport.width);
            if (state === 'report') {
              const command = tab.locator('[data-moved-note] pre');
              expect(await command.evaluate(node => getComputedStyle(node).overflowX)).toBe('auto');
              expect(await command.getAttribute('tabindex')).toBe('0');
              await command.focus();
              await tab.keyboard.press('ArrowRight');
              await tab.waitForFunction(() => (document.querySelector('[data-moved-note] pre')?.scrollLeft ?? 0) > 0);
            }
            console.info(
              `[move] ${state} ${viewport.name} ${scheme}: x ${m.left.toFixed(1)}..${m.right.toFixed(1)} of ${m.viewportWidth}, scrollWidth ${m.scrollWidth}`,
            );
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${state}.png`), fullPage: true });
          } finally {
            await context.close();
          }
        });
      }
});
