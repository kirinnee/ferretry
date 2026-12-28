/**
 * "CONTINUE A PAST CONVERSATION" ON THE NEW FERRET PAGE, in a real browser (O8-12). The REAL New ferret page with the REAL
 * Conversation panel in its slot (`fixtures/new-ferret-continue-scene.tsx`), over the rows the REAL conversation index made from
 * synthetic transcripts held in memory. One phone, light: picking a conversation fills the Folder box, limits the runtime field to its
 * harness, and Start POSTs a start that names THAT conversation id, which the fake daemon resumes. No console error, no sideways scroll.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { LinkableConversation } from '../../../contract/index.ts';
import { ConversationIndex, type IndexSource } from '../../../daemon/links/lib/conversation-index.ts';
import { claudeRecord, codexRollout, MemoryHistory, memorySqlite, PARSERS } from '../../support/history-tree.ts';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;

const LOGIN = '3b1a4a52-0000-4000-8000-0000000000a1';
const DEPLOY = '3b1a4a52-0000-4000-8000-0000000000b2';
const CODEX = '3b1a4a52-0000-4000-8000-0000000000c3';

/** Three synthetic conversations, made by the real index: two of Claude Code (one kept by a ferret) and one of Codex. */
const makeRows = async (): Promise<readonly LinkableConversation[]> => {
  const claude = new MemoryHistory();
  const codex = new MemoryHistory();
  const talk = (text: string, at: string, cwd: string) =>
    `${claudeRecord('user', text, at, cwd)}\n${claudeRecord('assistant', 'ok', at, cwd)}\n`;
  claude.set(
    `projects/-work-app/${LOGIN}.jsonl`,
    `${talk('please look at the login test', '2026-10-12T09:00:00.000Z', '/work/app')}${JSON.stringify({ type: 'ai-title', aiTitle: 'Fix flaky login test' })}\n`,
  );
  claude.set(
    `projects/-work-ops/${DEPLOY}.jsonl`,
    talk('can you look at why the deploy script fails on mac?', '2026-10-10T09:00:00.000Z', '/work/ops'),
  );
  codex.set(
    `sessions/2026/10/11/rollout-2026-10-11T09-00-00-${CODEX}.jsonl`,
    codexRollout(CODEX, '/work/api', 'add pagination to the orders endpoint', '2026-10-11T09:00:00.000Z'),
  );
  const sources: IndexSource[] = [
    { harness: 'claude-code', parser: 'claude', kind: 'computer', label: 'owner', files: claude },
    { harness: 'codex', parser: 'codex', kind: 'computer', label: 'owner', files: codex },
  ];
  const index = new ConversationIndex({
    sqlite: () => memorySqlite(),
    sources: async () => sources,
    ferretNames: async () => new Map(),
    parsers: PARSERS,
    nowMs: () => 0,
  });
  await index.refresh();
  return index.query().conversations.map(found => found.row);
};

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let rowsJson = '[]';

beforeAll(async () => {
  const rows = await makeRows();
  rowsJson = JSON.stringify(rows);
  directory = await mkdtemp(join(tmpdir(), 'ferretry-new-ferret-continue-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/new-ferret-continue-scene.tsx'],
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
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/rows.json') return new Response(rowsJson, { headers: { 'content-type': 'application/json' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1440', width: 1_440, height: 1_000, phone: false },
  { name: '390', width: 390, height: 900, phone: true },
] as const;
type Variant = (typeof VARIANTS)[number];

const SWITCH = '[data-new-ferret-switch]';
// The quiet link at the top right: it says "Continue a chat" while the page is on a new ferret.
const CONTINUE_CHOICE = SWITCH;

interface Recorded {
  route: string;
  body: unknown;
}

const withPage = async (
  variant: Variant,
  scheme: 'light' | 'dark',
  query: string,
  run: (tab: Page) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: scheme,
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
  });
  try {
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    tab.setDefaultTimeout(15_000);
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto(`${origin}/?theme=studio-${scheme}${query}`);
    await tab.waitForSelector(SWITCH);
    await run(tab);
    expect(errors, 'no console error').toEqual([]);
  } finally {
    await context.close();
  }
};

const noSideways = async (tab: Page): Promise<void> => {
  const widths = await tab.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll, 'the page does not scroll sideways').toBeLessThanOrEqual(widths.client);
};

/** A made-up picture: a coloured gradient with a letter, as a PNG, drawn in the page. */
const drawn = async (tab: Page, letter: string, hue: number): Promise<string> =>
  await tab.evaluate(
    async ([l, h]) => {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = 200;
      const g = c.getContext('2d') as CanvasRenderingContext2D;
      const grad = g.createLinearGradient(0, 0, 320, 200);
      grad.addColorStop(0, `hsl(${h}, 70%, 70%)`);
      grad.addColorStop(1, `hsl(${Number(h) + 60}, 60%, 45%)`);
      g.fillStyle = grad;
      g.fillRect(0, 0, 320, 200);
      g.fillStyle = '#fff';
      g.font = 'bold 90px sans-serif';
      g.fillText(String(l), 120, 130);
      const blob = await new Promise<Blob>(ok => c.toBlob(b => ok(b as Blob), 'image/png'));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let text = '';
      for (const b of bytes) text += String.fromCharCode(b);
      return btoa(text);
    },
    [letter, hue] as const,
  );

const addPicture = async (tab: Page, name: string, letter: string, hue: number): Promise<void> => {
  const picker = tab.locator('input[type="file"]:not([accept])').last();
  await picker.setInputFiles({
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(await drawn(tab, letter, hue), 'base64'),
  });
};

/** What the picture numbers must show in a real browser: three made-up pictures in the New ferret box, at the size the tab has now. */
const checkPictureNumbers = async (tab: Page, at: string): Promise<void> => {
  await addPicture(tab, 'garden.png', 'A', 120);
  await addPicture(tab, 'shed.png', 'B', 30);
  await addPicture(tab, 'fence.png', 'C', 250);
  await tab.waitForSelector('text=fence.png');
  await tab.waitForTimeout(300);
  const measured = await tab.evaluate(() => {
    const luminance = (css: string): number => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const g = canvas.getContext('2d') as CanvasRenderingContext2D;
      g.fillStyle = css;
      g.fillRect(0, 0, 1, 1);
      const [r, gg, b] = [...g.getImageData(0, 0, 1, 1).data].map(value => {
        const x = value / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r as number) + 0.7152 * (gg as number) + 0.0722 * (b as number);
    };
    const ratio = (element: Element): number => {
      const style = getComputedStyle(element);
      const one = luminance(style.color);
      const two = luminance(style.backgroundColor);
      return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
    };
    const hit = document.querySelector<HTMLElement>('button[data-attachment-number="1"]');
    // The button is the place to touch; the number a person sees is the small pill inside it.
    const pill = hit?.firstElementChild as HTMLElement | null | undefined;
    const thumb = hit?.closest('li')?.querySelector<HTMLElement>('img, [data-attachment-thumb]');
    const start = [...document.querySelectorAll<HTMLElement>('button')].find(button =>
      /Start ferret/u.test(button.textContent ?? ''),
    );
    const pillBox = pill?.getBoundingClientRect();
    const hitBox = hit?.getBoundingClientRect();
    const startBox = start?.getBoundingClientRect();
    const thumbBox = thumb?.getBoundingClientRect();
    // What a finger finds: the middle of the small picture opens it, the tile's X is its own, the number's own centre is the number's.
    const middle = (element: Element | null | undefined): { x: number; y: number } | undefined => {
      const box = element?.getBoundingClientRect();
      return box === undefined ? undefined : { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    };
    const tile = hit?.closest('li');
    const open = tile?.querySelector<HTMLElement>('button[aria-label^="Open"]');
    const remove = tile?.querySelector<HTMLElement>('button[aria-label^="Remove"]');
    const strip = hit?.closest('ul');
    const found = (point: { x: number; y: number } | undefined): Element | null =>
      point === undefined ? null : document.elementFromPoint(point.x, point.y);
    const stripBox = strip?.getBoundingClientRect();
    return {
      pictureOpens: open?.contains(found(middle(thumb))) ?? false,
      removeIsFree: remove?.contains(found(middle(remove))) ?? false,
      numberIsTouched: hit?.contains(found(middle(pill))) ?? false,
      numberIsClipped:
        pillBox === undefined || stripBox === undefined
          ? true
          : pillBox.left < stripBox.left || pillBox.top < stripBox.top,
      viewport: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      startRight: startBox?.right ?? Number.POSITIVE_INFINITY,
      startLeft: startBox?.left ?? Number.NEGATIVE_INFINITY,
      pillSize: pillBox === undefined ? 0 : Math.max(pillBox.width, pillBox.height),
      hitSize: hitBox === undefined ? 0 : Math.min(hitBox.width, hitBox.height),
      pillRatio: pill === null || pill === undefined ? 0 : ratio(pill),
      startRatio: start === undefined ? 0 : ratio(start),
      overThumb:
        pillBox === undefined || thumbBox === undefined
          ? undefined
          : pillBox.right > thumbBox.left &&
            pillBox.left < thumbBox.right &&
            pillBox.bottom > thumbBox.top &&
            pillBox.top < thumbBox.bottom,
    };
  });
  expect(measured.scrollWidth, `${at}: the page is no wider than the screen`).toBeLessThanOrEqual(measured.viewport);
  expect(measured.startLeft, `${at}: Start is on the screen (left)`).toBeGreaterThanOrEqual(0);
  expect(measured.startRight, `${at}: Start is on the screen (right)`).toBeLessThanOrEqual(measured.viewport);
  expect(measured.pictureOpens, `${at}: a press on the small picture opens it`).toBe(true);
  expect(measured.removeIsFree, `${at}: the tile's X is its own`).toBe(true);
  expect(measured.numberIsTouched, `${at}: a press on the number is the number's`).toBe(true);
  expect(measured.numberIsClipped, `${at}: the row does not cut the number off at its top or left`).toBe(false);
  expect(measured.pillSize, `${at}: the number is drawn small: at most 24 px`).toBeLessThanOrEqual(24);
  expect(measured.hitSize, `${at}: its place to touch is at least 44 px`).toBeGreaterThanOrEqual(44);
  expect(measured.pillRatio, `${at}: the number reads: 4.5 : 1 or more`).toBeGreaterThanOrEqual(4.5);
  expect(measured.startRatio, `${at}: Start reads too`).toBeGreaterThanOrEqual(4.5);
  expect(measured.overThumb, `${at}: the number is not over the small picture`).not.toBe(true);
};

describe('New ferret: continue a past conversation', () => {
  const variant = VARIANTS[1];
  const scheme = 'light';

  it('390 light: picking a conversation fills the form, and Start resumes THAT conversation', () =>
    withPage(variant, scheme, '', async tab => {
      // The picture numbers, drawn (3 made-up pictures in the real box): 390 light, 1280 light, 1280 dark; then the page is loaded again for the rest.
      const origin = new URL(tab.url()).origin;
      const load = async (width: number, height: number, mode: 'light' | 'dark') => {
        await tab.setViewportSize({ width, height });
        await tab.emulateMedia({ colorScheme: mode });
        await tab.goto(`${origin}/?theme=studio-${mode}`);
        await tab.waitForSelector(SWITCH);
      };
      await checkPictureNumbers(tab, 'the picture numbers at 390 light');
      await load(1_280, 1_000, 'light');
      await checkPictureNumbers(tab, 'the picture numbers at 1280 light');
      await load(1_280, 1_000, 'dark');
      await checkPictureNumbers(tab, 'the picture numbers at 1280 dark');
      await load(390, 900, 'light');
      await tab.click(CONTINUE_CHOICE);
      await tab.waitForSelector(`[data-continue-row="${LOGIN}"]`);
      await tab.click(`[data-continue-row="${LOGIN}"]`);
      await tab.waitForSelector('[data-continue-action]');
      await tab.click('[data-continue-action]');
      await tab.waitForSelector('[data-new-ferret-picked]');
      const picked = await tab.evaluate(() => ({
        chip: document.querySelector('[data-new-ferret-picked]')?.textContent ?? '',
        listOpen: document.querySelector('[data-continue-row]') !== null,
        folder: document.querySelector<HTMLInputElement>('#fy-new-ferret-folder')?.value,
        harness: (window as unknown as { __harness?: string }).__harness,
        mode: document.querySelector('#fy-new-ferret-mode')?.textContent ?? '',
      }));
      expect(picked.chip).toContain('Fix flaky login test');
      expect(picked.listOpen, 'the list folds away once a conversation is picked').toBe(false);
      expect(picked.folder, 'the folder comes from the conversation').toBe('/work/app');
      expect(picked.harness, 'the runtime field is limited to the conversation’s harness').toBe('claude-code');
      expect(picked.mode, 'the Mode picker is still there').toContain('Auto');
      await noSideways(tab);

      await tab.fill('#fy-new-ferret-runtime', 'claude-default');
      await tab.fill('#fy-new-ferret-prompt', 'Carry on with the fix');
      await tab.getByRole('button', { name: 'Start ferret' }).click();
      await tab.waitForFunction(() => window.location.pathname !== '/d/fake/new');
      const starts = await tab.evaluate(() =>
        (window as unknown as { __calls: Recorded[] }).__calls.filter(call => call.route === 'POST /v1/ferrets'),
      );
      expect(starts).toHaveLength(1);
      expect(starts[0]?.body).toMatchObject({
        runtime: 'claude-default',
        folder: '/work/app',
        mode: 'auto',
        prompt: 'Carry on with the fix',
        harnessConversation: LOGIN,
        harness: 'claude-code',
      });
      // The fake daemon is honest: it resumes a conversation only when its index holds it for that harness, and the
      // ferret it answers with is the resumed one (`resumed-1`), never a fresh one (`fresh-1`).
      expect(
        await tab.evaluate(() => (window as unknown as { __resumed?: string }).__resumed),
        'the daemon resumed the ORIGINAL conversation',
      ).toBe(LOGIN);
      expect(await tab.evaluate(() => window.location.pathname), 'it opens the resumed ferret’s chat').toBe(
        '/d/fake/ferrets/resumed-1/chat',
      );
    }));
});
