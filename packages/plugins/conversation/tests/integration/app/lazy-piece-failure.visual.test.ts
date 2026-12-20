/**
 * A FAILED LAZY PIECE NEVER COSTS THE READER THE COMPOSER, in a real browser (`fixtures/lazy-piece-failure-scene.tsx`): the
 * REAL `Composer` beside a screen-docked piece whose chunk fails to load.
 *
 *  - the failure card clears the composer: at a phone (390) and a desktop (1280) the editor and Send are what a pointer reaches
 *    at their centres (`elementFromPoint`), and the card does not overlap the composer at all;
 *  - Reload keeps what was typed: words typed and Reload clicked inside the 400 ms before the local draft save come back
 *    whole after the real page reload, even though the shared draft has no stream to keep them;
 *  - so does an ordinary reload of the page (pagehide).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, Page } from 'playwright-core';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-lazy-failure-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/lazy-piece-failure-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the lazy piece scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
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

const WINDOWS = [
  { name: '1280x713', width: 1_280, height: 713, phone: false },
  { name: '390x844', width: 390, height: 844, phone: true },
] as const;

const FIELD = '.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]';
const CARD = '[data-lazy-piece-failed]';

const open = async (size: (typeof WINDOWS)[number]) => {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.phone ? 2 : 1,
    ...(size.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(`${origin}/?theme=studio-light${size.phone ? '&compact=1' : ''}`);
  await tab.waitForSelector('[data-composer-send]');
  await tab.waitForSelector(CARD);
  return { tab, close: async () => await context.close() };
};

/** What a pointer reaches at the centre of `query`: the element itself (or inside it), never something laid over it. */
const reachable = async (tab: Page, query: string): Promise<boolean> =>
  await tab.evaluate(target => {
    const node = document.querySelector(target);
    if (node === null) return false;
    const box = node.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && node.contains(hit);
  }, query);

const overlap = async (tab: Page): Promise<boolean> =>
  await tab.evaluate(
    ({ card, form }) => {
      const a = document.querySelector(card)?.getBoundingClientRect();
      const b = document.querySelector(form)?.getBoundingClientRect();
      if (a === undefined || b === undefined) return true;
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    },
    { card: CARD, form: 'form.fy-composer' },
  );

const fieldText = async (tab: Page): Promise<string> =>
  await tab.evaluate(query => {
    const node = document.querySelector<HTMLElement>(query);
    return node instanceof HTMLTextAreaElement ? node.value : (node?.textContent ?? '');
  }, FIELD);

describe('a failed lazy piece beside the real composer', () => {
  for (const size of WINDOWS) {
    it(`at ${size.name}: the failure card never covers the editor or Send`, async () => {
      const { tab, close } = await open(size);
      try {
        expect(await overlap(tab), 'the card and the composer share no pixel').toBe(false);
        expect(await reachable(tab, FIELD), 'the editor is what a pointer reaches').toBe(true);
        expect(await reachable(tab, '[data-composer-send]'), 'Send is what a pointer reaches').toBe(true);
        expect(await reachable(tab, `${CARD} button`), 'Reload is what a pointer reaches').toBe(true);
        const card = await tab.evaluate(
          query => document.querySelector(query)?.getBoundingClientRect().toJSON() as DOMRect,
          CARD,
        );
        expect(card.top).toBeGreaterThanOrEqual(0);
        expect(card.left).toBeGreaterThanOrEqual(0);
        expect(card.right).toBeLessThanOrEqual(size.width);
      } finally {
        await close();
      }
    });

    it(`at ${size.name}: Reload clicked inside the 400 ms save window brings back every typed word`, async () => {
      const { tab, close } = await open(size);
      try {
        await tab.locator(FIELD).first().click();
        await tab.keyboard.type('first part saved. ');
        await tab.waitForTimeout(700);
        await tab.keyboard.type('and the newer suffix');
        // Inside the same 400 ms: the click that reloads the page, from the card's own button.
        const navigation = tab.waitForNavigation({ waitUntil: 'load' });
        await tab.evaluate(query => document.querySelector<HTMLButtonElement>(query)?.click(), `${CARD} button`);
        await navigation;
        await tab.waitForSelector(FIELD);
        await tab.waitForFunction(query => {
          const node = document.querySelector<HTMLElement>(query);
          return ((node instanceof HTMLTextAreaElement ? node.value : node?.textContent) ?? '').length > 0;
        }, FIELD);
        expect(await fieldText(tab)).toBe('first part saved. and the newer suffix');
      } finally {
        await close();
      }
    });
  }

  it('an ordinary reload of the page inside the 400 ms also keeps every typed word', async () => {
    const { tab, close } = await open(WINDOWS[0]);
    try {
      await tab.locator(FIELD).first().click();
      await tab.keyboard.type('typed and reloaded at once');
      await tab.reload({ waitUntil: 'load' });
      await tab.waitForFunction(query => {
        const node = document.querySelector<HTMLElement>(query);
        return ((node instanceof HTMLTextAreaElement ? node.value : node?.textContent) ?? '').length > 0;
      }, FIELD);
      expect(await fieldText(tab)).toBe('typed and reloaded at once');
    } finally {
      await close();
    }
  });
});
