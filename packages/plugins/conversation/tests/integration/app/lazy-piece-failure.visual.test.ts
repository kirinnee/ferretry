/**
 * A FORK FORM THAT FAILS TO LOAD COSTS THE READER NO CONTROL, in a real browser (`fixtures/lazy-piece-failure-scene.tsx`): a
 * chat page's header (Back, Search, Options), its log, and the REAL `Composer` under the REAL notice row, with the real
 * `LazyForkDialog` whose chunk always fails. The row is opened the way a person does: Options → Actions → Fork.
 *
 *  - the failure line stands in the chat's flow above the composer and shares no pixel with ANY interactive control on the
 *    page (every button, field and link is measured against it), at a phone (390 × 844) and a desktop (1280 × 713);
 *  - `elementFromPoint` at the centre of Options, every header control, the log's control, the editor and Send reaches that
 *    very control, with the line up, and the line's own Reload and Dismiss are reachable too;
 *  - Dismiss takes the line away and the composer keeps its place; Reload keeps what was typed: words typed and Reload
 *    clicked inside the 400 ms before the local draft save come back whole after the real page reload;
 *  - so does an ordinary reload of the page (pagehide);
 *  - on a phone's Files tab (the chat is mounted behind it with `display: none`), the same Options → Actions → Fork by pointer
 *    shows the failure where the person is: Reload and Dismiss are on screen and reached by `elementFromPoint`, the line is
 *    NOT in the hidden chat's row (a card fixed to the bottom), and Dismiss takes it away.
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

const CONTROLS = {
  options: '[data-header-control="options"]',
  back: '[data-header-control="back"]',
  search: '[data-header-control="search"]',
  log: '[data-log-control]',
  editor: FIELD,
  send: '[data-composer-send]',
} as const;

const open = async (size: (typeof WINDOWS)[number], failed = true, tabName = '') => {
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
  await tab.goto(
    `${origin}/?theme=studio-light${size.phone ? '&compact=1' : ''}${tabName === '' ? '' : `&tab=${tabName}`}`,
  );
  // On the Files tab the chat is mounted but hidden: its Send is attached, never visible.
  await tab.waitForSelector('[data-composer-send]', { state: tabName === '' ? 'visible' : 'attached' });
  if (failed) await openFork(tab);
  return { tab, close: async () => await context.close() };
};

/** Options → Actions → Fork into a new ferret…, by pointer, as a person does. */
const openFork = async (tab: Page): Promise<void> => {
  await tab.locator(CONTROLS.options).click();
  await tab.locator('[data-menu-actions]').click();
  await tab.locator('[data-menu-row="fork"]').click();
  await tab.waitForSelector(CARD);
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

/** Every interactive thing on the page that is not part of the failure line, and whether any shares a pixel with the line. */
const overlapping = async (tab: Page): Promise<string[]> =>
  await tab.evaluate(card => {
    const line = document.querySelector(card)?.getBoundingClientRect();
    if (line === undefined) return ['no failure line'];
    const found: string[] = [];
    const interactive =
      'button, a[href], input, select, textarea, [contenteditable="true"], [role="button"], [tabindex]';
    for (const node of document.querySelectorAll(interactive)) {
      if (node.closest(card) !== null) continue;
      const box = node.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (line.left < box.right && line.right > box.left && line.top < box.bottom && line.bottom > box.top)
        found.push(`${node.tagName.toLowerCase()} "${(node.textContent ?? '').trim().slice(0, 30)}"`);
    }
    return found;
  }, CARD);

const fieldText = async (tab: Page): Promise<string> =>
  await tab.evaluate(query => {
    const node = document.querySelector<HTMLElement>(query);
    return node instanceof HTMLTextAreaElement ? node.value : (node?.textContent ?? '');
  }, FIELD);

describe('a fork form that fails to load, beside the real chat controls', () => {
  for (const size of WINDOWS) {
    it(`at ${size.name}: the failure line stands in the chat's flow and shares no pixel with any control`, async () => {
      const { tab, close } = await open(size);
      try {
        expect(await overlapping(tab), 'interactive things under the line').toEqual([]);
        expect(
          await tab.evaluate(card => document.querySelector(card)?.closest('.fy-chat-input__column') !== null, CARD),
          'the line is a row in the chat input column',
        ).toBe(true);
        for (const [name, query] of Object.entries(CONTROLS))
          expect(await reachable(tab, query), `${name} is what a pointer reaches`).toBe(true);
        expect(await reachable(tab, `${CARD} button`), 'Reload is what a pointer reaches').toBe(true);
        const box = await tab.evaluate(
          query => document.querySelector(query)?.getBoundingClientRect().toJSON() as DOMRect,
          CARD,
        );
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(size.width);
        expect(box.bottom).toBeLessThanOrEqual(size.height);
      } finally {
        await close();
      }
    });

    it(`at ${size.name}: Dismiss takes the line away and every control is still where it was`, async () => {
      const { tab, close } = await open(size);
      try {
        await tab.locator(`${CARD} button`, { hasText: 'Dismiss' }).click();
        await tab.waitForSelector(CARD, { state: 'detached' });
        for (const [name, query] of Object.entries(CONTROLS))
          expect(await reachable(tab, query), `${name} is what a pointer reaches`).toBe(true);
      } finally {
        await close();
      }
    });

    it(`at ${size.name}: Reload clicked inside the 400 ms save window brings back every typed word`, async () => {
      const { tab, close } = await open(size, false);
      try {
        await tab.locator(FIELD).first().click();
        await tab.keyboard.type('first part saved. ');
        await tab.waitForTimeout(700);
        await openFork(tab);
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
      } finally {
        await close();
      }
    });
  }

  it('on the phone\u2019s Files tab the failure is on screen with Reload and Dismiss, not in the hidden chat row', async () => {
    const { tab, close } = await open(WINDOWS[1], true, 'files');
    try {
      expect(
        await tab.evaluate(() => getComputedStyle(document.querySelector('[data-phone-chat]') as Element).display),
      ).toBe('none');
      expect(
        await tab.evaluate(card => document.querySelector(card)?.getAttribute('data-lazy-piece-place'), CARD),
        'the line is a card fixed on screen',
      ).toBe('floating');
      expect(await tab.evaluate(card => document.querySelector(`[data-phone-chat] ${card}`) === null, CARD)).toBe(true);
      const box = await tab.evaluate(
        query => document.querySelector(query)?.getBoundingClientRect().toJSON() as DOMRect,
        CARD,
      );
      expect(box.width).toBeGreaterThan(0);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(WINDOWS[1].width);
      expect(box.bottom).toBeLessThanOrEqual(WINDOWS[1].height);
      expect(await reachable(tab, `${CARD} button:has-text("Reload")`), 'Reload is what a pointer reaches').toBe(true);
      expect(await reachable(tab, `${CARD} button:has-text("Dismiss")`), 'Dismiss is what a pointer reaches').toBe(
        true,
      );
      await tab.locator(`${CARD} button`, { hasText: 'Dismiss' }).click();
      await tab.waitForSelector(CARD, { state: 'detached' });
    } finally {
      await close();
    }
  });

  it('an ordinary reload of the page inside the 400 ms also keeps every typed word', async () => {
    const { tab, close } = await open(WINDOWS[0], false);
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

  it('a reload of a box that changed nothing leaves another tab\u2019s newer draft alone', async () => {
    const { tab, close } = await open(WINDOWS[0], false);
    try {
      await tab.locator(FIELD).first().click();
      await tab.keyboard.type('older words');
      await tab.waitForTimeout(700);
      // A second tab of the same ferret saves newer words under the same key, after this box loaded and saved.
      const newer = 'newer words from the other tab';
      await tab.evaluate(words => {
        for (const name of Object.keys(localStorage)) {
          const store = JSON.parse(localStorage.getItem(name) ?? 'null') as {
            drafts?: Record<string, { text: string }>;
          } | null;
          if (store?.drafts === undefined) continue;
          for (const entry of Object.values(store.drafts)) entry.text = words;
          localStorage.setItem(name, JSON.stringify(store));
        }
      }, newer);
      await tab.reload({ waitUntil: 'load' });
      await tab.waitForSelector('[data-composer-send]');
      await tab.waitForFunction(query => {
        const node = document.querySelector<HTMLElement>(query);
        return ((node instanceof HTMLTextAreaElement ? node.value : node?.textContent) ?? '').length > 0;
      }, FIELD);
      await tab.waitForTimeout(700);
      expect(await fieldText(tab)).toBe(newer);
      const saved = await tab.evaluate(() =>
        Object.keys(localStorage).flatMap(name =>
          Object.values(
            (JSON.parse(localStorage.getItem(name) ?? 'null') as { drafts?: Record<string, { text: string }> } | null)
              ?.drafts ?? {},
          ).map(entry => entry.text),
        ),
      );
      expect(saved).toEqual([newer]);
    } finally {
      await close();
    }
  });
});
