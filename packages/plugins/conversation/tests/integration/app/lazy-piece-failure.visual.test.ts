/**
 * A FORK FORM THAT FAILS TO LOAD COSTS THE READER NO TYPED WORD, in a real browser (`fixtures/lazy-piece-failure-scene.tsx`): the real
 * `Composer` under the real notice row, with the real `LazyForkDialog` whose chunk always fails. On a phone (390 × 844, light), words
 * typed and Reload clicked inside the 400 ms before the local draft save come back whole after the real page reload. No console
 * error, no sideways scroll.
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

const PHONE = { width: 390, height: 844 } as const;

const FIELD = '.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]';
const CARD = '[data-lazy-piece-failed]';

const open = async (failed = true) => {
  const context = await browser.newContext({
    viewport: PHONE,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(`${origin}/?theme=studio-light&compact=1`);
  await tab.waitForSelector('[data-composer-send]', { state: 'visible' });
  if (failed) await openForkFromMessage(tab);
  return { tab, close: async () => await context.close() };
};

/** A message's "Fork from here…", by pointer: the failure is the chat's own row. */
const openForkFromMessage = async (tab: Page): Promise<void> => {
  await tab.locator('[data-message-fork]').click();
  await tab.waitForSelector(CARD);
};

const fieldText = async (tab: Page): Promise<string> =>
  await tab.evaluate(query => {
    const node = document.querySelector<HTMLElement>(query);
    return node instanceof HTMLTextAreaElement ? node.value : (node?.textContent ?? '');
  }, FIELD);

describe('a fork form that fails to load, beside the real chat controls', () => {
  it('Reload clicked inside the 400 ms save window brings back every typed word', async () => {
    const { tab, close } = await open(false);
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(error.message));
    try {
      await tab.locator(FIELD).first().click();
      await tab.keyboard.type('first part saved. ');
      await tab.waitForTimeout(700);
      await openForkFromMessage(tab);
      await tab.locator(FIELD).first().click();
      await tab.keyboard.type('and the newer suffix');
      // Inside the same 400 ms: the click that reloads the page, from the line's own button.
      const navigation = tab.waitForNavigation({ waitUntil: 'load' });
      await tab.evaluate(query => document.querySelector<HTMLButtonElement>(query)?.click(), `${CARD} button`);
      await navigation;
      await tab.waitForSelector(FIELD);
      await tab.waitForFunction(query => {
        const node = document.querySelector<HTMLElement>(query);
        return ((node instanceof HTMLTextAreaElement ? node.value : node?.textContent) ?? '').length > 0;
      }, FIELD);
      expect(await fieldText(tab)).toBe('first part saved. and the newer suffix');
      expect(errors).toEqual([]);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await close();
    }
  });
});
