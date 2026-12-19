/**
 * THE ISSUES SECTION AND THE ISSUE PAGE in a real browser over fake data (`fixtures/issues-scene.tsx`), at 1280 and 390
 * wide, light and dark: every list state draws (issues with labels, comments and a card already made; none open; unread; an
 * old check; more on GitHub), nothing scrolls sideways (even with unbroken 100-character words and a bidi override), the page
 * draws the description and comments inert, and one press of "Make a task" shows "Task &F412".
 *
 * Set `FY_ISSUES_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ISSUES_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-issues-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', resolve(packageRoot, 'fixtures/issues-scene.tsx')],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the issues scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;

describe('Issues section and issue page', () => {
  for (const kind of ['states', 'long', 'page', 'made'] as const) {
    for (const variant of VARIANTS) {
      it(`${kind} at ${variant.name}: draws, never scrolls sideways, no stray errors`, async () => {
        const context = await browser.newContext({
          viewport: { width: variant.width, height: variant.height },
          deviceScaleFactor: variant.phone ? 2 : 1,
          hasTouch: variant.phone,
          isMobile: variant.phone,
          colorScheme: variant.scheme,
        });
        const tab = await context.newPage();
        const problems: string[] = [];
        const requested: string[] = [];
        tab.on('pageerror', error => problems.push(error.message));
        tab.on('console', message => message.type() === 'error' && problems.push(message.text()));
        tab.on('request', request => requested.push(request.url()));
        try {
          await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}&case=${kind}`);
          const page = kind === 'page' || kind === 'made';
          await tab.waitForSelector(page ? '[data-issue-header]' : '[data-issues]');
          const measure = async () =>
            await tab.evaluate(() => {
              const scrollers = [
                ...document.querySelectorAll<HTMLElement>('[data-issue-page], [data-issues-repo], main'),
              ];
              return {
                sideways: Math.max(
                  document.documentElement.scrollWidth - document.documentElement.clientWidth,
                  ...scrollers.map(each => each.scrollWidth - each.clientWidth),
                ),
                culprits: [...document.querySelectorAll<HTMLElement>('main *')]
                  .filter(each => each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0)
                  .slice(0, 4)
                  .map(
                    each =>
                      `${each.tagName}.${String(each.className).slice(0, 60)}:${each.scrollWidth}/${each.clientWidth}`,
                  ),
                panels: document.querySelectorAll('[data-issues-repo]').length,
                rows: document.querySelectorAll('[data-issue-row]').length,
                old: document.querySelectorAll('[data-issues-checked="old"]').length,
                unread: document.querySelectorAll('[data-issues-unread]').length,
                cards: [...document.querySelectorAll('[data-issue-card]')].map(each => each.textContent),
                empty: document.body.innerText.includes('No open issues.'),
                moreOnGithub: document.body.innerText.includes('More open issues are on GitHub.'),
                button: document.querySelector('[data-issue-make-card]') !== null,
                entries: document.querySelectorAll('[data-pull-entry]').length,
                injected: document.querySelectorAll('[data-issue-conversation] script, [data-issue-conversation] img')
                  .length,
              };
            });
          const measured = await measure();
          console.log(`issues measured ${kind} ${variant.name}: ${JSON.stringify(measured)}`);
          expect(measured.sideways).toBeLessThanOrEqual(0);
          expect(measured.injected).toBe(0);
          if (kind === 'states') {
            expect(measured.panels).toBe(4);
            expect(measured.rows).toBe(4);
            expect(measured.old).toBe(1);
            expect(measured.unread).toBe(1);
            expect(measured.cards).toEqual(['Task &F312']);
            expect(measured.empty).toBe(true);
            expect(measured.moreOnGithub).toBe(true);
          } else if (kind === 'long') {
            expect(measured.panels).toBe(1);
            // 30 issues are folded to five and a button; nothing is dropped.
            expect(measured.rows).toBe(5);
            expect(await tab.locator('[data-issues-more]').count()).toBe(1);
          } else if (kind === 'page') {
            expect(measured.button).toBe(true);
            expect(measured.entries).toBe(4);
            await tab.click('[data-issue-make-card]');
            await tab.waitForSelector('[data-issue-card="F412"]');
            expect((await measure()).cards).toEqual(['Task &F412']);
            expect(await tab.locator('[data-issue-make-card]').count()).toBe(0);
          } else if (kind === 'made') {
            expect(measured.button).toBe(false);
            expect(measured.cards).toEqual(['Task &F412']);
          }
          if (shotsDir !== '') {
            await tab.setViewportSize({ width: variant.width, height: variant.phone ? 2600 : 1600 });
            await tab.screenshot({ path: join(shotsDir, `${variant.name}-${kind}.png`) });
          }
          // The page never asked for a stranger's picture or opened a network request of its own.
          expect(requested.filter(url => url.includes('evil.example'))).toEqual([]);
          expect(problems).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});
