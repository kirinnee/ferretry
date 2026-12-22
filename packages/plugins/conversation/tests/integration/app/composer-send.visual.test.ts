/**
 * THE FERRET PAGE'S COMPOSER CAN SEND, in a real browser on a phone (390, light): the REAL `Composer` in the chat page's own column
 * structure (`fixtures/composer-send-scene.tsx`) over a fake daemon that records every send. Send is INSIDE the window, takes a real
 * click, and the click sends the typed words; no console error, nothing scrolls sideways.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-composer-send-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/composer-send-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the composer send scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  const { css, js } = await build();
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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

const FIELD = '.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]';

it('on a phone, Send is inside the window and sends the typed words', async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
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
  tab.setDefaultTimeout(8_000);
  try {
    await tab.goto(`${origin}/?theme=studio-light&compact=1`);
    await tab.waitForSelector('[data-composer-send]');
    await tab.locator(FIELD).first().click();
    await tab.keyboard.type('hello from the app');
    const seen = await tab.evaluate(() => {
      const send = document.querySelector('[data-composer-send]')?.getBoundingClientRect();
      return {
        window: { width: window.innerWidth, height: window.innerHeight },
        send: {
          top: send?.top ?? NaN,
          bottom: send?.bottom ?? NaN,
          left: send?.left ?? NaN,
          right: send?.right ?? NaN,
        },
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(seen.send.top, 'Send starts inside the window').toBeGreaterThanOrEqual(0);
    expect(seen.send.bottom, 'Send ends inside the window (not painted below the strip)').toBeLessThanOrEqual(
      seen.window.height,
    );
    expect(seen.send.left).toBeGreaterThanOrEqual(0);
    expect(seen.send.right).toBeLessThanOrEqual(seen.window.width);
    expect(seen.overflow, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
    await tab.click('[data-composer-send]');
    await tab.waitForFunction(() => (window as unknown as { __sent: unknown[] }).__sent.length >= 1);
    const sent = await tab.evaluate(() => (window as unknown as { __sent: { message: string }[] }).__sent);
    expect(sent.map(entry => entry.message)).toEqual(['hello from the app']);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
