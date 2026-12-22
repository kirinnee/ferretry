/**
 * THE RUNTIMES PLUGIN'S LISTS ARE THE APP'S SELECT BOX, in a real browser over fake data (`fixtures/select-box-scene.tsx`): the
 * owner's line "for dropdown, please use a custom component instead of the browser's default ... on mobile, make it appear in
 * the middle as a modal ... like a combo box, where people can type to search". Two real controls are driven end to end, with
 * nine runtimes so the list is long enough to search:
 *
 *   New ferret's runtime field   nine TILES, every runtime at once -> press one -> Start: the exact request the fake `/v1/ferrets` route receives
 *   Move's runtime field         the closed box: open -> type -> pick -> Start: the same request, from the app's own SelectBox
 *
 * at 390 with touch (a CENTRED dialog), light. The scene holds 0 `select`
 * elements.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);
const packageRoot = import.meta.dir;

interface Received {
  readonly method: string;
  readonly path: string;
  readonly contentType: string | null;
  readonly body: unknown;
}

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
/** Every request the fake daemon's routes were sent (the page's own asset loads are not recorded). */
const received: Received[] = [];

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-runtimes-select-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/select-box-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the runtimes select scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const url = new URL(request.url);
      if (url.pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname.startsWith('/v1/')) {
        received.push({
          method: request.method,
          path: url.pathname,
          contentType: request.headers.get('content-type'),
          body: await request.json().catch(() => null),
        });
        return Response.json({ ok: true });
      }
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const PHONE = { name: '390', width: 390, height: 844, phone: true } as const;

const openScene = async (
  scene: 'start' | 'move' | 'default',
  viewport: typeof PHONE,
  theme: 'light' | 'dark',
  label = '',
) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
    colorScheme: theme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  await tab.goto(
    `${origin}/?scene=${scene}&theme=studio-${theme}${label === '' ? '' : `&label=${encodeURIComponent(label)}`}`,
  );
  return { context, tab };
};

/** The open list: a popover listbox (mouse) or a centred dialog (phone), and the geometry the owner's line is about. */
const listing = async (tab: Page) =>
  await tab.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>('.fy-dialog [role="dialog"]');
    const popover = document.querySelector<HTMLElement>('[data-select-popover]');
    const box = (dialog ?? popover)?.getBoundingClientRect();
    const input = document.querySelector<HTMLInputElement>('.fy-sb__input');
    return {
      asDialog: dialog !== null,
      asPopover: popover !== null,
      centreDx: box === undefined ? null : Math.abs(box.left + box.width / 2 - window.innerWidth / 2),
      centreDy: box === undefined ? null : Math.abs(box.top + box.height / 2 - window.innerHeight / 2),
      options: [...document.querySelectorAll('[role="option"]')].map(
        option => option.querySelector('[data-label]')?.textContent ?? '',
      ),
      headings: [...document.querySelectorAll('.fy-sb__heading')].map(heading => heading.textContent ?? ''),
      hasSearch: input !== null,
      searchFocused: input !== null && document.activeElement === input,
      pageOverflowsX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });

/**
 * The closed box at rest: what it shows, and whether the part that tells two accounts apart is READ (laid out inside the
 * box, wrapped onto a second line if need be) and not cut by an ellipsis or a clip, which is what a phone's narrow box
 * did when the account came last in the words.
 */
const closedBox = async (tab: Page, box: string) =>
  await tab.evaluate(selector => {
    const trigger = document.querySelector<HTMLElement>(selector);
    const value = trigger?.querySelector<HTMLElement>('.fy-sb__value');
    if (trigger === null || trigger === undefined || value === null || value === undefined) return null;
    const at = trigger.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(value);
    const text = range.getBoundingClientRect();
    return {
      text: value.textContent ?? '',
      ellipsis: value.scrollWidth > value.clientWidth + 1 || value.scrollHeight > value.clientHeight + 1,
      inside: text.left >= at.left - 1 && text.right <= at.right + 1 && text.bottom <= at.bottom + 1,
    };
  }, box);

const expectAccountRead = async (tab: Page, box: string, words: string): Promise<void> => {
  const shown = await closedBox(tab, box);
  expect(shown?.text, 'the closed box says which account').toBe(words);
  expect(shown?.ellipsis, 'nothing of it is cut off').toBe(false);
  expect(shown?.inside, 'all of it lies inside the box').toBe(true);
};

const requestsTo = (path: string): Received[] => received.filter(request => request.path === path);

/** One test, two fields: New ferret's tiles and Move's closed box, each on a phone: pick a runtime, Start sends exactly that runtime. */
it('Runtime fields: New ferret pick a tile, Move pick from the box, Start sends it (390, light)', async () => {
  received.length = 0;
  const errors: string[] = [];
  const watch = (tab: Page): void => {
    tab.on('pageerror', error => errors.push(error.message));
    tab.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
  };
  // New ferret: every runtime is a tile of one radio group; pressing one chooses it, and Start sends exactly that one.
  const start = await openScene('start', PHONE, 'light');
  watch(start.tab);
  try {
    const { tab } = start;
    await tab.waitForSelector('[data-runtime-tile]');
    expect(await tab.locator('select').count(), 'no native select on the page').toBe(0);
    expect(await tab.locator('[role="combobox"]').count(), 'no closed box on New ferret').toBe(0);
    expect(await tab.locator('[data-runtime-tile][role="radio"]').count(), 'nine runtimes, all on the page').toBe(9);
    // The first usable runtime is already chosen.
    expect(await tab.getAttribute('[data-runtime-tile="claude-personal"]', 'aria-checked')).toBe('true');
    await tab.click('[data-runtime-tile="codex-night"]');
    expect(await tab.getAttribute('[data-runtime-tile="codex-night"]', 'aria-checked')).toBe('true');
    expect(await tab.getAttribute('[data-runtime-tile="claude-personal"]', 'aria-checked')).toBe('false');
    expect(requestsTo('/v1/ferrets'), 'nothing is sent before Start').toEqual([]);
    await tab.click('[data-start]');
    await tab.waitForSelector('[data-started]:not(:empty)');
    expect(requestsTo('/v1/ferrets'), 'exactly one request, carrying the picked runtime').toEqual([
      {
        method: 'POST',
        path: '/v1/ferrets',
        contentType: 'application/json',
        body: { runtime: 'codex-night', folder: '/work/project' },
      },
    ]);
    expect((await listing(tab)).pageOverflowsX, 'no horizontal page overflow').toBe(false);
  } finally {
    await start.context.close();
  }

  // Move: the app's own closed select box, a centred dialog with a search field on a phone.
  received.length = 0;
  const move = await openScene('move', PHONE, 'light');
  watch(move.tab);
  try {
    const { tab } = move;
    const box = '[data-runtime-select] [role="combobox"]';
    await tab.waitForSelector(box);
    expect(await tab.locator('[data-runtime-tile]').count(), 'no tiles on Move').toBe(0);
    // The first usable runtime of the harness is already chosen, and the part that tells two accounts apart is read.
    await expectAccountRead(tab, box, 'Codex · signed in on this machine — kirin@studio.example');
    await tab.click(box);
    await tab.waitForSelector('[role="option"]');
    const open = await listing(tab);
    expect(open.options.length, 'the four Codex runtimes').toBe(4);
    expect(open.asDialog, 'a dialog on a phone').toBe(true);
    expect(open.centreDx ?? 99, 'dialog centred, x').toBeLessThanOrEqual(8);
    expect(open.centreDy ?? 99, 'dialog centred, y').toBeLessThanOrEqual(8);
    expect(open.hasSearch, 'a search field on a phone').toBe(true);
    await tab.keyboard.type('night');
    await tab.waitForFunction(() => document.querySelectorAll('[role="option"]').length === 1);
    await tab.keyboard.press('Enter');
    await tab.waitForFunction(() => document.querySelector('[role="option"]') === null);
    await expectAccountRead(tab, box, 'Codex · signed in on this machine — night@studio.example');
    await tab.click('[data-start]');
    await tab.waitForSelector('[data-started]:not(:empty)');
    expect(requestsTo('/v1/ferrets'), 'exactly one request, carrying the picked runtime').toEqual([
      {
        method: 'POST',
        path: '/v1/ferrets',
        contentType: 'application/json',
        body: { runtime: 'codex-night', folder: '/work/project' },
      },
    ]);
  } finally {
    await move.context.close();
  }
  expect(errors, 'no console error').toEqual([]);
});
