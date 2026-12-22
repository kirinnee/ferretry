/**
 * THE SIGN IN STEP in a real browser over fake data (`fixtures/sign-in-step-scene.tsx`), on a phone, ONE happy path: both ticked tools
 * were signed out when the page was shown, a moment later the machine says both are signed in, each row reads Ready and offers no
 * further way to sign in, and Next is open. Nothing scrolls sideways and the page logs no error. (The rest of the old matrix, its
 * Antigravity and built-in rows and its rigs, is deleted.)
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-sign-in-step-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/sign-in-step-scene.tsx'],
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
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body{height:100%;margin:0}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

it('both tools end Ready with no further way to sign in, and Next is open (390, light)', async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 800 },
    colorScheme: 'light',
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors: string[] = [];
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    await tab.goto(`${origin}/?state=ready&theme=studio-light&motion=reduced`);
    await tab.waitForSelector('[data-choice="claude-code"]');
    await tab.waitForSelector('[data-choice="codex"]');
    await tab.waitForSelector('[data-choice="codex"] .fy-cl__pill[data-status="ready"]');
    await tab.waitForSelector('[data-choice="claude-code"] .fy-cl__pill[data-status="ready"]');
    const page = await tab.evaluate(() => ({
      rows: [...document.querySelectorAll<HTMLElement>('[data-choice]')].map(row => row.getAttribute('data-choice')),
      ways: document.querySelectorAll('[data-sign-in-way]').length,
      next: (document.querySelector('[data-step-next]') as HTMLButtonElement | null)?.disabled,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    expect(page.rows, 'the two ticked tools').toEqual(['claude-code', 'codex']);
    expect(page.ways, 'Ready rows offer no way to sign in').toBe(0);
    expect(page.next, 'Next is open').toBe(false);
    expect(page.overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
    expect(errors, 'no console error').toEqual([]);
  } finally {
    await context.close();
  }
});
