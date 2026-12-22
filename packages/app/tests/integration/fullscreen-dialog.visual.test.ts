import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CDPSession, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);
let directory = '';
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'fy-fullscreen-dialog-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(import.meta.dir, 'fixtures/fullscreen-dialog-scene.tsx'),
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`Dialog scene build failed: ${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { js: string; css: string };
  const [js, css] = await Promise.all([readFile(manifest.js, 'utf8'), readFile(manifest.css, 'utf8')]);
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request =>
      new URL(request.url).pathname === '/scene.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/scene.js"></script></body></html>`,
            { headers: { 'content-type': 'text/html' } },
          ),
  });
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { recursive: true, force: true });
});

// Escape is a real platform close request in Chromium. Bypass only the app's parallel Escape
// handler, without preventing default, so Chromium itself delivers CloseWatcher's cancel/close.
// Unlike page.goBack(), this exercises the native close-request path and its activation limits.
const platformCloseRequest = async (page: Page) => {
  const cdp = await page.context().newCDPSession(page);
  await platformValue(
    cdp,
    `document.addEventListener('keydown', event => event.stopImmediatePropagation(), {
    capture: true, once: true
  });
  `,
  );
  await page.keyboard.press('Escape');
  await cdp.detach();
};

// Playwright's evaluate/locator helpers set CDP userGesture=true. Even READING activation that
// way warms a cold document. Native reads and listener setup must explicitly leave it false.
const platformValue = async <T>(cdp: CDPSession, expression: string): Promise<T> => {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    userGesture: false,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value as T;
};
const platformWait = (cdp: CDPSession, condition: string) =>
  platformValue(
    cdp,
    `new Promise(resolve => {
    const poll = () => (${condition}) ? requestAnimationFrame(() => resolve(true)) : requestAnimationFrame(poll);
    poll();
  })`,
  );

describe('full-screen Dialog in Chromium', () => {
  it('keeps a cold required Request unanswered through repeated native close requests without re-arming', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await page.addInitScript(() => {
        const platform = window as Window & { CloseWatcher?: new () => EventTarget };
        const NativeWatcher = platform.CloseWatcher;
        if (NativeWatcher === undefined) throw new Error('This browser must support native CloseWatcher');
        platform.CloseWatcher = new Proxy(NativeWatcher, {
          construct(target, args) {
            const watcher = Reflect.construct(target, args) as EventTarget;
            const root = document.documentElement;
            root.dataset.watcherCreated = String(Number(root.dataset.watcherCreated ?? '0') + 1);
            watcher.addEventListener('cancel', event => {
              root.dataset.watcherCancelable = String(event.cancelable);
            });
            watcher.addEventListener('close', () => {
              root.dataset.watcherClosed = 'yes';
            });
            return watcher;
          },
        });
      });
      await page.goto(`${server.url.origin}/?initial=1`);
      await platformWait(cdp, `document.documentElement.dataset.watcherCreated === '1'`);
      expect(await platformValue(cdp, 'navigator.userActivation.hasBeenActive')).toBe(false);
      const historyLength = await platformValue(cdp, 'history.length');
      for (let attempt = 0; attempt < 3; attempt++) {
        await platformCloseRequest(page);
        expect(await platformValue(cdp, `document.querySelectorAll('[role="dialog"]').length`)).toBe(1);
        expect(await platformValue(cdp, 'history.length')).toBe(historyLength);
        expect(await platformValue(cdp, 'document.documentElement.dataset.watcherCreated')).toBe('1');
        expect(await platformValue(cdp, 'navigator.userActivation.hasBeenActive')).toBe(false);
      }
      // Cold requests are not cancelable: the browser consumes the watcher, but cannot answer
      // or dismiss the Request. A subsequent genuine departure is allowed (host re-lists on return).
      expect(await platformValue(cdp, 'document.documentElement.dataset.watcherClosed')).toBe('yes');
      expect(await platformValue(cdp, 'document.documentElement.dataset.watcherCancelable')).toBe('false');
      await page.locator('[data-dismiss]').click();
      await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
    } finally {
      await context.close();
    }
  });
});
