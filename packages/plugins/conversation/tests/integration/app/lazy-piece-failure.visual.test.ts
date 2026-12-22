/**
 * A FORK FORM THAT FAILS TO LOAD COSTS THE READER NO CONTROL, in a real browser (`fixtures/lazy-piece-failure-scene.tsx`): a
 * chat page's header (Back, Search, Options), the phone's tabs (Chat, Files, Terminal with a key bar), a log, and the REAL
 * `Composer` under the REAL notice row, with the real `LazyForkDialog` whose chunk always fails. Two ways to the form:
 *
 * A message's "Fork from here…" (Chat tab only):
 *  - the failure line stands in the chat's flow above the composer and shares no pixel with ANY interactive control on the
 *    page, at a phone (390 × 844) and a desktop (1280 × 713); `elementFromPoint` reaches every control and the line's Reload;
 *  - Dismiss takes the line away; Reload keeps what was typed (words typed and Reload clicked inside the 400 ms before the
 *    local draft save come back whole after the real page reload), and so does an ordinary reload (pagehide);
 *  - the line stays in ITS chat: switch to Files and back, it is not drawn over Files, and it is there again on Chat.
 *
 * Options → Actions → Fork (any tab): the row fetches the chunk first and says a failure in the menu's own toast, so
 *  - from Chat, Files and Terminal (phone) the toast is on screen with its words, nothing is drawn in a chat row, and the
 *    header, the tabs, the composer and every Terminal key still reach themselves by `elementFromPoint`;
 *  - a toast said on Files is still on screen after switching to Chat, and the other way round;
 *  - the toast's ✕ takes it away.
 * (The scene's toast is a copy of core's markup and placement and does not time out, so a measurement is not racing a timer;
 * core's own tests hold the real toast's 6 s.)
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
/** Waits until the draft box has SAVED these words (the 400 ms save window has run), by asking the page's own store. */
const waitForSavedDraft = async (tab: Page, words: string): Promise<void> => {
  await tab.waitForFunction(
    text => Object.keys(localStorage).some(name => (localStorage.getItem(name) ?? '').includes(text)),
    words,
  );
};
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
  if (failed) await openForkFromMessage(tab);
  return { tab, close: async () => await context.close() };
};

/** A message's "Fork from here…", by pointer: the failure is the chat's own row. */
const openForkFromMessage = async (tab: Page): Promise<void> => {
  await tab.locator('[data-message-fork]').click();
  await tab.waitForSelector(CARD);
};

const TOAST = '[data-action-toast] [role="status"]';

/** Options → Actions → Fork into a new ferret…, by pointer, as a person does: the failure is the menu's toast. */
const openForkFromOptions = async (tab: Page): Promise<void> => {
  await tab.locator(CONTROLS.options).click();
  await tab.locator('[data-menu-actions]').click();
  await tab.locator('[data-menu-row="fork"]').click();
  await tab.waitForFunction(query => (document.querySelector(query)?.textContent ?? '') !== '', TOAST);
};

const switchTab = async (tab: Page, name: 'chat' | 'files' | 'terminal'): Promise<void> => {
  await tab.locator(`[data-tab="${name}"]`).click();
  await tab.waitForSelector(name === 'chat' ? '[data-composer-send]' : `[data-${name}-panel]`, { state: 'visible' });
};

const box = async (tab: Page, query: string): Promise<DOMRect> =>
  await tab.evaluate(selector => document.querySelector(selector)?.getBoundingClientRect().toJSON() as DOMRect, query);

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
        await waitForSavedDraft(tab, 'first part saved.');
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
      } finally {
        await close();
      }
    });
  }

  it('the message path\u2019s line stays in its own chat: Files and back (and Files first, then Chat)', async () => {
    const { tab, close } = await open(WINDOWS[1]);
    try {
      expect(
        await tab.evaluate(card => getComputedStyle(document.querySelector(card) as Element).position, CARD),
      ).not.toBe('fixed');
      await switchTab(tab, 'files');
      expect(await tab.locator(CARD).isVisible(), 'not drawn over Files').toBe(false);
      expect(await reachable(tab, '[data-files-control]'), 'a Files control is what a pointer reaches').toBe(true);
      expect(await tab.evaluate(card => document.querySelectorAll(card).length, CARD)).toBe(1);
      await switchTab(tab, 'chat');
      expect(await tab.locator(CARD).isVisible(), 'it is there again on Chat').toBe(true);
      expect(await overlapping(tab), 'interactive things under the line').toEqual([]);
      expect(await reachable(tab, `${CARD} button`), 'Reload is what a pointer reaches').toBe(true);
      await switchTab(tab, 'terminal');
      expect(await tab.locator(CARD).isVisible()).toBe(false);
      await switchTab(tab, 'chat');
      await tab.locator(`${CARD} button`, { hasText: 'Dismiss' }).click();
      await tab.waitForSelector(CARD, { state: 'detached' });
    } finally {
      await close();
    }
  });

  it('Options \u2192 Actions \u2192 Fork says a failed form in the toast, on Chat, and every control still reaches itself', async () => {
    const { tab, close } = await open(WINDOWS[1], false);
    try {
      await openForkFromOptions(tab);
      expect(await tab.textContent(TOAST)).toContain('Could not load the fork form. Reload this page, then try again.');
      expect(await tab.locator(CARD).count(), 'nothing is drawn in a chat row').toBe(0);
      const toast = await box(tab, '[data-action-toast]');
      expect(toast.left).toBeGreaterThanOrEqual(0);
      expect(toast.right).toBeLessThanOrEqual(WINDOWS[1].width);
      expect(toast.bottom).toBeLessThanOrEqual(WINDOWS[1].height);
      for (const [name, query] of Object.entries(CONTROLS))
        expect(await reachable(tab, query), `${name} is what a pointer reaches`).toBe(true);
      for (const name of ['chat', 'files', 'terminal'])
        expect(await reachable(tab, `[data-tab="${name}"]`), `the ${name} tab is what a pointer reaches`).toBe(true);
      expect(await reachable(tab, '[data-action-toast] button'), 'the toast\u2019s own \u2715 is reachable').toBe(true);
      await tab.locator('[data-action-toast] button').click();
      await tab.waitForFunction(query => (document.querySelector(query)?.textContent ?? '') === '', TOAST);
    } finally {
      await close();
    }
  });

  it('a toast said from Files-first is still on screen on Chat, and one said on Chat is still there on Files', async () => {
    const { tab, close } = await open(WINDOWS[1], false, 'files');
    try {
      await openForkFromOptions(tab);
      expect(await tab.locator('[data-action-toast]').isVisible()).toBe(true);
      expect(await reachable(tab, '[data-files-control]'), 'a Files control is what a pointer reaches').toBe(true);
      await switchTab(tab, 'chat');
      expect(await tab.locator('[data-action-toast] [role="status"]').textContent()).toContain(
        'Could not load the fork form',
      );
      expect(await tab.locator(CARD).count()).toBe(0);
      for (const [name, query] of Object.entries(CONTROLS))
        expect(await reachable(tab, query), `${name} is what a pointer reaches`).toBe(true);
      await switchTab(tab, 'files');
      expect(await tab.locator('[data-action-toast]').isVisible()).toBe(true);
      expect(await reachable(tab, '[data-files-control]')).toBe(true);
    } finally {
      await close();
    }
  });

  it('on the Terminal tab the toast leaves every key of the key bar reaching itself', async () => {
    const { tab, close } = await open(WINDOWS[1], false, 'terminal');
    try {
      await openForkFromOptions(tab);
      expect(await tab.locator('[data-action-toast]').isVisible()).toBe(true);
      for (const key of ['Esc', 'Tab', 'Ctrl', 'Up', 'Down'])
        expect(await reachable(tab, `[data-terminal-key="${key}"]`), `${key} is what a pointer reaches`).toBe(true);
      expect(await tab.evaluate(card => document.querySelectorAll(card).length, CARD)).toBe(0);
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
      await waitForSavedDraft(tab, 'older words');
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
      // A window, not a wait: this proves a save does NOT overwrite the newer draft, so it must outlast the 400 ms save delay.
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
