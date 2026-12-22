/**
 * THE ONBOARDING "PERMISSIONS" STEP in a real browser over fake data (`fixtures/permissions-step-scene.tsx`), on a phone: Next is the
 * only thing that writes, and choosing "Ask me before risky actions" writes permissionMode in both harness files and nothing else.
 * (The rest of the old matrix is deleted.)
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium, pageSettled } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-permissions-step-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/permissions-step-scene.tsx'],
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const PHONE = { width: 390, height: 844 } as const;

const writes = (tab: Page) =>
  tab.evaluate(() => (window as unknown as { __writes: { path: string; text: string; etag?: string }[] }).__writes);

it('Next writes only permissionMode: choosing "Ask me" sets Auto mode in both files and nothing else (390, light)', async () => {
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
  tab.setDefaultTimeout(8_000);
  const errors: string[] = [];
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    await tab.goto(`${origin}/?theme=studio-light`);
    await tab.waitForSelector('[data-permissions-defaults]');
    expect(await tab.locator('[data-permissions-defaults] input[value="skip"]').isChecked()).toBe(true);
    expect(await writes(tab), 'nothing is written before Next').toEqual([]);
    await tab.locator('[data-permissions-defaults] label', { hasText: 'Ask me before risky actions' }).click();
    expect(await writes(tab), 'choosing writes nothing either').toEqual([]);
    await pageSettled(tab);
    await tab.locator('[data-step-next]').click();
    await tab.waitForFunction(() => (window as unknown as { __writes: unknown[] }).__writes.length === 2);
    expect(await writes(tab)).toEqual([
      { path: 'harness-claude-code.yaml', text: 'binary: /fake/bin/claude\npermissionMode: auto\n', etag: 'e1' },
      { path: 'harness-codex.yaml', text: 'binary: /fake/bin/codex\npermissionMode: auto\n', etag: 'e1' },
    ]);
    const overflow = await tab.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
    expect(errors, 'no console error').toEqual([]);
  } finally {
    await context.close();
  }
});
