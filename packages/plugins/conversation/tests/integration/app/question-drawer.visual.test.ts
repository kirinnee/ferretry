/**
 * A PENDING QUESTION, FOLDED, in a real browser on a phone (390, light): the chat shows one line above the composer; a click opens
 * the very same form, an option picked and Submit sends it, and Escape folds it. The scene (`fixtures/question-drawer-scene.tsx`)
 * is the real `QuestionDrawer` and `QuestionForm` over fixed fake data. No console error, nothing scrolls sideways.
 */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-question-drawer-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/question-drawer-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the question scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

it('folds to one line, opens to the form, sends the picked answer and folds on Escape (phone, light)', async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  try {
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
    await tab.goto(`${origin}/?theme=studio-light`);
    const line = tab.locator('.fy-question-drawer-line');
    await line.waitFor();
    // Closed: one line, no options, no Submit.
    expect(await line.getAttribute('aria-expanded')).toBe('false');
    expect(await line.innerText()).toContain('asked: Fix');
    expect(await tab.locator('input').count()).toBe(0);
    expect(await tab.locator('.fy-question-submit').count()).toBe(0);
    expect((await line.boundingBox())?.height ?? 999).toBeLessThanOrEqual(60);
    // Open: the same form, answerable.
    await line.click();
    expect(await line.getAttribute('aria-expanded')).toBe('true');
    await tab.locator('.fy-question-submit').waitFor();
    expect(await tab.locator('input').count()).toBeGreaterThan(1);
    expect(
      await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
    // Answered: the picked option is what the form sends.
    await tab.locator('.fy-question-option', { hasText: 'Patch the parser' }).click();
    await tab.locator('.fy-question-submit').click();
    await tab.waitForFunction(() => (window as unknown as { __answered: string[][] }).__answered.length === 1);
    expect(await tab.evaluate(() => (window as unknown as { __answered: string[][] }).__answered)).toEqual([
      ['Patch the parser'],
    ]);
    // Escape folds it.
    await tab.keyboard.press('Escape');
    await tab.waitForFunction(() => document.querySelectorAll('.fy-question-submit').length === 0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
