/**
 * THE ACTION TOAST NEVER COVERS A TERMINAL KEY with the phone's Bottom bar on, in a real browser at 390x844 (`fixtures/action-toast-bottom-bar-scene.tsx`).
 *
 * The toast is fixed 96px above the window's foot. With the Bottom bar the Terminal tab's key row sits ABOVE the bar, so its
 * upper edge fell inside the toast and a tap on it hit the toast. The bar now publishes its height (`--bottom-nav-h`) and the toast
 * rises by it. For every key: the point at its centre and the one at its top edge both hit the key itself, and the toast is
 * wholly on screen.
 *
 * The inset is the browser's own (`Emulation.setSafeAreaInsetsOverride`), at 0 and at 34 (an iPhone 15 Pro).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

type Browser = Awaited<ReturnType<typeof sharedChromium>>;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-action-toast-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/action-toast-bottom-bar-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(built.css, 'utf8');
  const js = await readFile(built.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('the action toast over the Bottom bar and the Terminal keys', () => {
  it('keeps its old place at 390x844 with no Bottom bar (side rail layout)', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const page = await context.newPage();
    try {
      await page.goto(`${origin}/d/ws/settings/toast-probe/probe?nav=left`);
      await page.waitForSelector('[data-ferret-action-item="toast-probe"]');
      await page.click('[data-ferret-action-item="toast-probe"]');
      await page.click('[data-raise-toast]');
      await page.waitForSelector('.fy-action-toast');
      const found = await page.evaluate(() => ({
        bar: document.querySelector('.fy-nav--bottom') !== null,
        published: document.documentElement.style.getPropertyValue('--bottom-nav-h'),
        bottom: Number.parseFloat(getComputedStyle(document.querySelector('.fy-action-toast') as HTMLElement).bottom),
      }));
      expect(found).toEqual({ bar: false, published: '', bottom: 96 });
    } finally {
      await context.close();
    }
  });

  for (const inset of [0, 34]) {
    it(`covers no key at 390x844 (home inset ${inset})`, async () => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('pageerror', error => problems.push(error.message));
      try {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: inset } } as never);
        await page.goto(`${origin}/d/ws/settings/toast-probe/probe`);
        await page.waitForSelector('[data-ferret-action-item="toast-probe"]');
        await page.waitForSelector('.fy-nav--bottom', { timeout: 15_000 }).catch(async (error: Error) => {
          throw new Error(`${error.message}\n${(await page.evaluate(() => document.body.innerHTML)).slice(0, 3_000)}`);
        });
        await page.waitForSelector('[data-terminal-key]');
        // The toast arrives through the REAL panel: the form's button calls `host.notify`, `Floating` draws it in document.body.
        await page.click('[data-ferret-action-item="toast-probe"]');
        await page.click('[data-raise-toast]');
        await page.waitForSelector('.fy-action-toast');
        const found = await page.evaluate(() => {
          const rect = (element: Element) => {
            const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
            return { left, right, top, bottom, width, height };
          };
          const nav = document.querySelector('.fy-nav--bottom') as HTMLElement;
          const bar = document.querySelector('[role="toolbar"][aria-label="Terminal keys"]') as HTMLElement;
          const toast = document.querySelector('.fy-action-toast') as HTMLElement;
          const keys = [...document.querySelectorAll('[data-terminal-key]')].map(key => {
            const box = rect(key);
            const hit = (x: number, y: number) => document.elementFromPoint(x, y) === key;
            const cx = (box.left + box.right) / 2;
            return {
              name: key.getAttribute('data-terminal-key'),
              box,
              centre: hit(cx, (box.top + box.bottom) / 2),
              top: hit(cx, box.top + 0.5),
            };
          });
          return {
            nav: rect(nav),
            bar: rect(bar),
            toast: rect(toast),
            keys,
            published: document.documentElement.style.getPropertyValue('--bottom-nav-h'),
            inFrame: toast.closest('.fy-frame') !== null,
            parentIsBody: toast.parentElement === document.body,
            toastBottomOffset: Number.parseFloat(getComputedStyle(toast).bottom),
            width: window.innerWidth,
            height: window.innerHeight,
          };
        });
        expect(found.nav.height).toBeGreaterThan(40);
        // The bar's own height, rounded as the browser rounds an offset height (never short of it).
        const published = Number.parseFloat(found.published);
        expect(published).toBeGreaterThanOrEqual(found.nav.height);
        expect(published).toBeLessThan(found.nav.height + 1);
        // The stand-in key bar ends exactly where the real bar begins, as the workspace column does.
        expect(Math.abs(found.bar.bottom - found.nav.top)).toBeLessThan(1);
        // Portalled out of the frame (the rule must not depend on a frame ancestor), and raised by the bar's height.
        expect(found.inFrame).toBe(false);
        expect(found.parentIsBody).toBe(true);
        expect(found.toastBottomOffset).toBeGreaterThanOrEqual(96 + published);
        expect(found.keys.length).toBe(8);
        for (const key of found.keys) {
          expect({ key: key.name, centre: key.centre }).toEqual({ key: key.name, centre: true });
          expect({ key: key.name, top: key.top }).toEqual({ key: key.name, top: true });
        }
        // Wholly on screen, and clear of the key bar and the bar of places.
        expect(found.toast.left).toBeGreaterThanOrEqual(0);
        expect(found.toast.right).toBeLessThanOrEqual(found.width);
        expect(found.toast.top).toBeGreaterThanOrEqual(0);
        expect(found.toast.bottom).toBeLessThanOrEqual(found.bar.top);
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});
