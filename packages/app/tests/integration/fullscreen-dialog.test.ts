import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CDPSession, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(30_000);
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

const open = async (width = 390, query = '') => {
  const browser = await sharedChromium();
  const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${server.url.origin}/?${query}`);
  await page.locator('[data-open]').click();
  await page.locator('[role="dialog"]').waitFor();
  return { page, close: () => context.close() };
};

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
  it('opens an initially visible dismissible dialog in StrictMode without dismissing it', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await page.goto(`${server.url.origin}/?initial=1&dismissible=1`);
      await platformWait(cdp, `document.querySelector('[role="dialog"]') !== null`);
      expect(await platformValue(cdp, 'navigator.userActivation.hasBeenActive')).toBe(false);
      await platformCloseRequest(page);
      await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
    } finally {
      await context.close();
    }
  });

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
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark']) {
      it(`fills ${width}px in ${mode}, retaining one body scroller and a visible footer`, async () => {
        const { page, close } = await open(width, `theme=studio-${mode}&long=1`);
        try {
          const rect = await page.locator('[role="dialog"]').boundingBox();
          expect(rect).toEqual({ x: 0, y: 0, width, height: 844 });
          const geometry = await page.evaluate(() => {
            const panel = document.querySelector('.fy-dialog__panel') as HTMLElement;
            const body = document.querySelector('[data-dialog-body]') as HTMLElement;
            return {
              panelOverflow: getComputedStyle(panel).overflow,
              bodyOverflow: getComputedStyle(body).overflowY,
              bodyScrollable: body.scrollHeight > body.clientHeight,
              animation: getComputedStyle(panel).animationName,
              background: getComputedStyle(panel).backgroundColor,
              pageOverflow: document.documentElement.scrollWidth > innerWidth,
            };
          });
          expect(geometry.panelOverflow).toBe('hidden');
          expect(geometry.bodyOverflow).toBe('auto');
          expect(geometry.bodyScrollable).toBe(true);
          expect(geometry.animation).toBe('none');
          expect(geometry.background).not.toBe('rgba(0, 0, 0, 0)');
          expect(geometry.pageOverflow).toBe(false);
          const footer = await page.locator('.fy-dialog__foot').boundingBox();
          expect(footer).not.toBeNull();
          expect((footer?.y ?? 0) + (footer?.height ?? 0)).toBe(844);
        } finally {
          await close();
        }
      });
    }

  it('makes the page unreachable to clicks, focus and scrolling, and wraps Tab both ways', async () => {
    const { page, close } = await open();
    try {
      expect(await page.locator('#root').getAttribute('inert')).toBe('');
      await page.evaluate(() => (document.querySelector('[data-background]') as HTMLElement).focus());
      expect(await page.locator('[role="dialog"]').evaluate(element => element.contains(document.activeElement))).toBe(
        true,
      );
      await page.locator('[data-background]').click({ force: true });
      expect(await page.locator('[data-background-clicks]').textContent()).toBe('0');
      const y = await page.evaluate(() => scrollY);
      await page.mouse.wheel(0, 800);
      expect(await page.evaluate(() => scrollY)).toBe(y);
      // ActionRow puts the primary first on phones, so the quiet dismissal is the last tab stop.
      await page.locator('[data-dismiss]').focus();
      await page.keyboard.press('Tab');
      expect(await page.locator('[data-details]').evaluate(element => element === document.activeElement)).toBe(true);
      await page.keyboard.press('Shift+Tab');
      expect(await page.locator('[data-dismiss]').evaluate(element => element === document.activeElement)).toBe(true);
      await page.keyboard.press('Escape');
      expect(await page.locator('[role="dialog"]').count()).toBe(1);
      const historyLength = await page.evaluate(() => history.length);
      for (let attempt = 0; attempt < 3; attempt++) {
        await platformCloseRequest(page);
        expect(await page.locator('[role="dialog"]').count()).toBe(1);
        expect(await page.evaluate(() => history.length)).toBe(historyLength);
      }
      // A policy change remains live after a platform watcher has been consumed.
      await page.locator('input[type="checkbox"]').check();
      await page.keyboard.press('Escape');
      await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
      expect(await page.locator('#root').getAttribute('inert')).toBeNull();
      expect(await page.locator('[data-open]').evaluate(element => element === document.activeElement)).toBe(true);
    } finally {
      await close();
    }
  });

  for (const action of ['Escape', 'Back', 'Close request', 'Dismiss request', 'Allow sign-in']) {
    it(`honours ${action} and returns to the opener when allowed`, async () => {
      const { page, close } = await open(390, 'dismissible=1');
      try {
        if (action === 'Escape') await page.keyboard.press('Escape');
        else if (action === 'Back') await platformCloseRequest(page);
        else await page.getByRole('button', { name: action, exact: true }).click();
        await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
        expect(await page.locator('[data-open]').evaluate(element => element === document.activeElement)).toBe(true);
        expect(await page.locator('#root').getAttribute('inert')).toBeNull();
      } finally {
        await close();
      }
    });
  }

  it('keeps the required dialog blocked when a nested centred dialog closes', async () => {
    const { page, close } = await open();
    try {
      await page.locator('[data-details]').click();
      expect(await page.locator('[role="dialog"]').count()).toBe(2);
      await page.keyboard.press('Escape');
      expect(await page.locator('[role="dialog"]').count()).toBe(1);
      expect(await page.locator('[data-details]').evaluate(element => element === document.activeElement)).toBe(true);
      expect(await page.locator('#root').getAttribute('inert')).toBe('');
      await page.keyboard.press('Escape');
      expect(await page.locator('[role="dialog"]').count()).toBe(1);
      await page.locator('[data-dismiss]').click();
      expect(await page.locator('[role="dialog"]').count()).toBe(0);
    } finally {
      await close();
    }
  });

  it('focuses and operates the top dialog when both portals mount together, then restores the lower one', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(`${server.url.origin}/?initial=1&nested=1`);
      const top = page.getByRole('dialog', { name: 'Request details', exact: true });
      await top.waitFor();
      expect(await top.evaluate(element => element === document.activeElement)).toBe(true);
      expect(await top.evaluate(element => element.closest('.fy-dialog')?.hasAttribute('inert'))).toBe(false);
      await page.getByRole('button', { name: 'Close details', exact: true }).click();
      await top.waitFor({ state: 'detached' });
      const lower = page.getByRole('dialog', { name: 'Sign-in request', exact: true });
      expect(await lower.evaluate(element => element === document.activeElement)).toBe(true);
      expect(await lower.evaluate(element => element.closest('.fy-dialog')?.hasAttribute('inert'))).toBe(false);
      expect(await page.locator('#root').getAttribute('inert')).toBe('');
      await page.locator('[data-dismiss]').click();
      await lower.waitFor({ state: 'detached' });
      expect(await page.locator('#root').getAttribute('inert')).toBeNull();
    } finally {
      await context.close();
    }
  });

  it('keeps safe-area content inside the viewport and follows the software keyboard', async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(() => {
        const style = document.documentElement.style;
        for (const [name, value] of Object.entries({
          '--inset-top': '24px',
          '--inset-bottom': '34px',
          '--inset-left': '12px',
          '--inset-right': '12px',
        }))
          style.setProperty(name, value);
      });
      await page.waitForFunction(() => document.querySelector('.fy-dialog__head')?.getBoundingClientRect().y === 24);
      const head = await page.locator('.fy-dialog__head').boundingBox();
      const foot = await page.locator('.fy-dialog__foot').boundingBox();
      expect(head?.y).toBe(24);
      expect(head?.x).toBe(12);
      expect((foot?.y ?? 0) + (foot?.height ?? 0)).toBe(810);
      await page.evaluate(() => {
        document.documentElement.dataset.keyboard = 'open';
        document.documentElement.style.setProperty('--app-h', '420px');
        document.documentElement.style.setProperty('--app-top', '50px');
      });
      // The shared reduced-motion rule still permits a 1ms transition. Wait for the new box,
      // rather than racing its first frame or sleeping for an arbitrary duration.
      await page.waitForFunction(() => {
        const box = document.querySelector('.fy-dialog')?.getBoundingClientRect();
        return box?.height === 420 && box.y === 50;
      });
      expect(await page.locator('[role="dialog"]').boundingBox()).toEqual({ x: 0, y: 50, width: 390, height: 420 });
      const keyboardFooter = await page.locator('.fy-dialog__foot').boundingBox();
      expect((keyboardFooter?.y ?? 0) + (keyboardFooter?.height ?? 0)).toBe(470);
    } finally {
      await close();
    }
  });
});
