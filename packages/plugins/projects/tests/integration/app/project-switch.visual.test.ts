/**
 * The project switch sheet in a real browser, on a phone (390, light), over a fake daemon and the real shell: the project page's
 * name opens a bottom sheet, every row is a 44 px target inside the screen, and picking a project closes the sheet and goes to THAT
 * project (the URL and the page's own switcher name it), with no console error. One test: the dialog, the pins, the bottom bar and the
 * long list were deleted (visual-cut-1).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-project-switch-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-switch-scene.tsx'],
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const PHONE = { width: 390, height: 844 } as const;

const noSideways = async (tab: Page): Promise<void> => {
  const widths = await tab.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll, 'no sideways scroll').toBeLessThanOrEqual(widths.client);
};

describe('Switch project', () => {
  it('opens the sheet on a phone and picks a project', async () => {
    const context = await browser.newContext({
      viewport: PHONE,
      colorScheme: 'light',
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(error.message));
    tab.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    try {
      await tab.goto(`${origin}/?theme=studio-light&view=nav&projects=7`);
      await tab.waitForSelector('[data-project-switch-open]', { timeout: 15_000 });
      await tab.locator('[data-project-switch-open]').click();
      await tab.waitForSelector('[data-project-switch="sheet"]');
      const heights = await tab
        .locator('[data-switch-row] button[title]')
        .evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height));
      expect(heights.length, 'every project is a row').toBe(7);
      for (const height of heights) expect(height, 'a finger-sized target').toBeGreaterThanOrEqual(43.5);
      await noSideways(tab);
      await tab.locator('[data-switch-row="docs"] button[title]').click();
      await tab.locator('[data-bottom-sheet="project-switch"]').waitFor({ state: 'detached' });
      await tab.waitForURL(/\/d\/ws\/projects\/00000000-0000-4000-8000-000000000003$/u);
      await tab.waitForSelector('[data-project-switch-open][aria-label="docs, switch project"]');
      await noSideways(tab);
      expect(errors, 'no console error').toEqual([]);
    } finally {
      await context.close();
    }
  });
});
