/**
 * SCROLLING A LONG CHAT ALL THE WAY BACK TO ITS FIRST MESSAGE, in a real browser, on a phone and a desktop.
 *
 * The scene (`tests/integration/fixtures/chat-history-scene.tsx`) is the real `Transcript` and the real chat
 * log history over a daemon that pages 1,500 current-format records. The reader wheels up:
 * older pages load by themselves before the reader reaches them, a page arriving never moves the message
 * under the reader, and the walk ends at the conversation's first message with every message on screen once.
 *
 * Set `FY_HISTORY_SHOTS_DIR` to keep `<viewport>-<scheme>-loading.png`, `-landed.png`, `-loading-top.png` and `-start.png`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import type { TranscriptHistoryControl } from '../../../app/chat/transcript-history-row.tsx';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

/**
 * THE SAMPLE. The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly
 * grid (FY_VISUAL_GRID=full) draws every width in both schemes.
 */
type Sized = number | { readonly width: number } | { readonly viewport: { readonly width: number } };
const widthOf = (entry: Sized): number =>
  typeof entry === 'number' ? entry : 'width' in entry ? entry.width : entry.viewport.width;
const sampleGrid = (entries: readonly Sized[]) =>
  cells(entries.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ width: widthOf(entry), scheme }))));
const sampledEntries = <Entry extends Sized>(entries: readonly Entry[]): readonly Entry[] => {
  const picked = sampleGrid(entries);
  return entries.filter(entry => picked.some(cell => cell.width === widthOf(entry)));
};
const schemesAt = (entries: readonly Sized[], entry: Sized): readonly ('light' | 'dark')[] =>
  sampleGrid(entries)
    .filter(cell => cell.width === widthOf(entry))
    .map(cell => cell.scheme);
const sampledSchemes = (entries: readonly Sized[], scheme: 'light' | 'dark') => {
  const picked = sampleGrid(entries);
  return (['light', 'dark'] as const).filter(each => picked.some(cell => cell.scheme === each) && each === scheme);
};

type TranscriptHistoryStatus = TranscriptHistoryControl['status'];

/** This file's folder: the scene paths below are relative to it, and the builder runs here. */
const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_HISTORY_SHOTS_DIR ?? '';

const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; }
  .scene-messages { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
  .scene-chat .fy-transcript-shell { flex: 1 1 auto; margin: 0 auto; max-width: 760px; padding: 0 16px; width: 100%; box-sizing: border-box; min-height: 0; }
`;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-chat-history-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/chat-history-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the chat-history scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const { css, js } = await build();
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** The shell's real bar has one shared delay and fade; visual proof waits for actual visible ink. */
const pendingBarVisible = async (tab: Page): Promise<void> => {
  await tab.waitForFunction(
    () => {
      const bar = document.querySelector<HTMLElement>('[data-loading="bar"]');
      if (bar === null) return false;
      const style = getComputedStyle(bar);
      return (
        style.visibility !== 'hidden' &&
        Number(style.opacity) > 0.95 &&
        style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
        style.backgroundColor !== 'transparent'
      );
    },
    {},
    { timeout: 2_000 },
  );
};

const shoot = async (tab: Page, name: string): Promise<void> => {
  if (shotsDir === '') return;
  await settled(tab);
  if (await tab.evaluate(() => window.__olderHeld)) await pendingBarVisible(tab);
  await tab.screenshot({ path: join(shotsDir, `${name}.png`) });
};

const framesSettled = async (tab: Page): Promise<void> =>
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

const status = async (tab: Page): Promise<string> => await tab.evaluate(() => window.__historyStatus);

/**
 * The page has landed AND is on screen: the transcript holds an older page back, still saying "loading", until its rows are
 * read (`transcript-staging.ts`), so a measurement taken before that would see nothing move and prove nothing.
 */
const pageShown = async (tab: Page): Promise<void> => {
  await tab.waitForFunction(() => window.__historyStatus !== 'loading');
  await tab.waitForFunction(
    () =>
      (document.querySelector('.fy-transcript-history') as HTMLElement | null)?.dataset.history !== 'loading' &&
      document.querySelector('.fy-transcript-staged') === null,
  );
};

/** Wheels up over the transcript, as a reader does, by `pixels`. */
const wheelUp = async (tab: Page, pixels: number): Promise<void> => {
  const box = await tab.locator('.fy-transcript').boundingBox();
  if (box === null) throw new Error('no transcript on screen');
  await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await tab.mouse.wheel(0, -pixels);
};

/** The first MESSAGE row the reader can see (never the history row above them), kept on the window, and where its top is. */
const markTopRow = async (tab: Page): Promise<number> =>
  await tab.evaluate(() => {
    const viewport = document.querySelector('.fy-transcript') as HTMLElement;
    const top = viewport.getBoundingClientRect().top;
    const rows = [...document.querySelectorAll('.fy-transcript-content [data-transcript-kind]')] as HTMLElement[];
    const row = rows.find(candidate => candidate.getBoundingClientRect().bottom > top + 40) as HTMLElement;
    (window as unknown as { __row: HTMLElement }).__row = row;
    return row.getBoundingClientRect().top;
  });

const markedRowTop = async (tab: Page): Promise<number> =>
  await tab.evaluate(() => (window as unknown as { __row: HTMLElement }).__row.getBoundingClientRect().top);

const VIEWPORTS = [
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
  { name: 'desktop', viewport: { width: 1_280, height: 900 }, deviceScaleFactor: 1 },
] as const;

describe('a pending older page has a visible loading indicator', () => {
  for (const { name, viewport, deviceScaleFactor } of sampledEntries(VIEWPORTS))
    for (const scheme of schemesAt(VIEWPORTS, { viewport }))
      it(`shows the shell bar while a held page is pending on ${name} in ${scheme}`, async () => {
        const context = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor });
        try {
          const tab = await context.newPage();
          await tab.goto(`${server?.url.origin}/?theme=studio-${scheme}`);
          await tab.waitForFunction(() => document.body.innerText.includes('Answer 1499.'));
          await framesSettled(tab);
          await tab.evaluate(() => window.__holdOlder());
          for (let step = 0; step < 60 && !(await tab.evaluate(() => window.__olderHeld)); step++) {
            await wheelUp(tab, 100_000);
            await framesSettled(tab);
          }
          expect(await tab.evaluate(() => window.__olderHeld)).toBe(true);
          expect(await status(tab)).toBe('loading');
          await pendingBarVisible(tab);
          const box = await tab.getByRole('progressbar', { name: 'Loading', exact: true }).boundingBox();
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(3);
          expect(box?.width ?? 0).toBeGreaterThanOrEqual(viewport.width - 1);
          expect(box?.y).toBe(0);
          expect(await tab.evaluate(() => window.__olderHeld)).toBe(true);
          await shoot(tab, `${name}-${scheme}-pending-indicator`);
          await tab.evaluate(() => window.__releaseOlder());
          await pageShown(tab);
        } finally {
          await context.close();
        }
      }, 30_000);
});

describe('phone search filter chips', () => {
  for (const scheme of sampledSchemes([390], 'light'))
    it(`keeps the last filter fully inside the phone in ${scheme}`, async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
      try {
        const tab = await context.newPage();
        await tab.goto(`${server?.url.origin}/?theme=studio-${scheme}&search=1`);
        const chip = tab.getByRole('button', { name: 'Tools & thinking', exact: true });
        await chip.waitFor({ state: 'visible' });
        await tab.evaluate(() => document.fonts.ready);
        await framesSettled(tab);
        const box = await chip.boundingBox();
        const filters = tab.locator('.fy-chat-search__filters');
        const clip = await filters.boundingBox();
        expect(box).not.toBeNull();
        expect(clip).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(390);
        expect(box!.x + box!.width).toBeLessThanOrEqual(clip!.x + clip!.width);
        expect(await filters.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await shoot(tab, `phone-${scheme}-search-filters`);
      } finally {
        await context.close();
      }
    }, 30_000);
});

describe('phone search input', () => {
  for (const scheme of sampledSchemes([390], 'light'))
    it(`gives the search input its row width and an unclipped placeholder in ${scheme}`, async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
      try {
        const tab = await context.newPage();
        await tab.goto(`${server?.url.origin}/?theme=studio-${scheme}&search=1`);
        const input = tab.getByRole('searchbox', { name: 'Search this conversation', exact: true });
        await input.waitFor({ state: 'visible' });
        await tab.evaluate(() => document.fonts.ready);
        await framesSettled(tab);
        const layout = await input.evaluate(element => {
          const field = element as HTMLInputElement;
          const style = getComputedStyle(field);
          const canvas = document.createElement('canvas').getContext('2d')!;
          canvas.font = style.font;
          return {
            input: field.getBoundingClientRect().width,
            row: field.closest('.fy-chat-search__row')!.getBoundingClientRect().width,
            scroll: field.scrollWidth,
            client: field.clientWidth,
            placeholder: canvas.measureText(field.placeholder).width,
            available: field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
          };
        });
        expect(layout.input).toBeGreaterThanOrEqual(layout.row * 0.6);
        expect(layout.scroll).toBeLessThanOrEqual(layout.client);
        expect(layout.placeholder).toBeLessThanOrEqual(layout.available);
        await shoot(tab, `phone-${scheme}-search-input`);
      } finally {
        await context.close();
      }
    }, 30_000);
});

describe('scrolling a long chat back to its first message', () => {
  for (const { name, viewport, deviceScaleFactor } of sampledEntries(VIEWPORTS))
    for (const scheme of schemesAt(VIEWPORTS, { viewport }))
      it(`reaches the first message without a jump on a ${name} in ${scheme}`, async () => {
        const context = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${scheme}`);
          await tab.waitForFunction(() => document.body.innerText.includes('Answer 1499.'));
          await framesSettled(tab);
          expect(await status(tab)).toBe('more');

          // The reader wheels up until a page is on its way, and holds still while it lands.
          await tab.evaluate(() => window.__holdOlder());
          for (let step = 0; step < 60 && (await status(tab)) !== 'loading'; step += 1) await wheelUp(tab, 600);
          expect(await status(tab)).toBe('loading');
          await framesSettled(tab);
          const before = await markTopRow(tab);
          await shoot(tab, `${name}-${scheme}-loading`);
          await tab.evaluate(() => window.__releaseOlder());
          await pageShown(tab);
          await framesSettled(tab);
          // The page went in ABOVE the reader: what they were looking at did not move.
          expect(Math.abs((await markedRowTop(tab)) - before)).toBeLessThan(1);
          await shoot(tab, `${name}-${scheme}-landed`);

          // A reader who outran the pages sits at the very top while one loads, and stays put when it lands.
          await tab.evaluate(() => window.__holdOlder());
          for (let step = 0; step < 60 && (await status(tab)) !== 'loading'; step += 1) await wheelUp(tab, 100_000);
          await wheelUp(tab, 100_000);
          await framesSettled(tab);
          await tab.waitForFunction(() => document.body.innerText.includes('Loading older messages'));
          const atTop = await markTopRow(tab);
          await shoot(tab, `${name}-${scheme}-loading-top`);
          await tab.evaluate(() => window.__releaseOlder());
          await pageShown(tab);
          await framesSettled(tab);
          expect(Math.abs((await markedRowTop(tab)) - atTop)).toBeLessThan(1);

          // On up to the top, page by page.
          for (let step = 0; step < 400 && (await status(tab)) !== 'start'; step += 1) {
            await wheelUp(tab, 4_000);
            await framesSettled(tab);
          }
          expect(await status(tab)).toBe('start');
          await wheelUp(tab, 10_000);
          await framesSettled(tab);
          await tab.waitForFunction(() => document.body.innerText.includes('Beginning of the conversation'));
          await shoot(tab, `${name}-${scheme}-start`);

          // Every question was retained exactly once. Far settled pieces now have measured placeholders;
          // the first question is actually drawn at the top, and drawn questions never duplicate.
          const questions = await tab.evaluate(() =>
            [...document.body.innerText.matchAll(/Question (\d+):/g)].map(match => Number(match[1])),
          );
          expect(await tab.evaluate(() => window.__historyQuestions())).toEqual(
            Array.from({ length: 150 }, (_, index) => index * 10),
          );
          expect(questions).toContain(0);
          expect(new Set(questions).size).toBe(questions.length);
        } finally {
          await context.close();
        }
      }, 120_000);
});

const RETRY_CASES = [
  { name: '390', width: 390, height: 844, scheme: 'dark', scale: 2 },
  { name: '768', width: 768, height: 900, scheme: 'dark', scale: 1 },
  { name: '1280', width: 1_280, height: 800, scheme: 'dark', scale: 1 },
  { name: '1280', width: 1_280, height: 800, scheme: 'light', scale: 1 },
] as const;

/** e-retry: a failed older page offers a real button, and pressing it is the person's press, so a passkey prompt can open. */
describe('a failed older page', () => {
  for (const { name, width, height, scheme, scale } of RETRY_CASES)
    it(`offers a labelled retry that loads it as the person's press (${name}, ${scheme})`, async () => {
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: scheme,
        deviceScaleFactor: scale,
      });
      try {
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.goto(`${origin}/?theme=studio-${scheme}`);
        await tab.waitForFunction(() => document.body.innerText.includes('Answer 1499.'));
        await framesSettled(tab);

        await tab.evaluate(() => window.__failOlder());
        for (let step = 0; step < 60 && (await status(tab)) !== 'error'; step += 1) {
          await wheelUp(tab, 100_000);
          await framesSettled(tab);
        }
        expect(await status(tab)).toBe('error');
        await wheelUp(tab, 100_000);
        await framesSettled(tab);
        const retry = tab.getByRole('button', { name: /try again/iu });
        expect(await retry.count()).toBe(1);
        if (width === 390)
          expect((await retry.boundingBox())?.height ?? 0, 'the retry is a 44px target at 390').toBeGreaterThanOrEqual(
            44,
          );
        await shoot(tab, `retry-${name}-${scheme}-failed`);
        // The failed read was the page's own (the reader scrolled): no press yet.
        expect(await tab.evaluate(() => window.__olderPresses)).toEqual([null]);

        await retry.click();
        await tab.waitForFunction(() => window.__historyStatus !== 'error');
        await tab.waitForFunction(() => window.__olderPresses.length >= 2);
        expect((await tab.evaluate(() => window.__olderPresses))[1]).toBe(false);
        await tab.waitForFunction(() => window.__historyStatus === 'more' || window.__historyStatus === 'start');
        await shoot(tab, `retry-${name}-${scheme}-loaded`);
      } finally {
        await context.close();
      }
    }, 120_000);
});

describe('searching a long chat and jumping to a match', () => {
  for (const { name, viewport, deviceScaleFactor } of sampledEntries(VIEWPORTS))
    for (const scheme of schemesAt(VIEWPORTS, { viewport }))
      it(`finds an old message, loads back to it and marks it on a ${name} in ${scheme}`, async () => {
        const context = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${scheme}&search=1`);
          await tab.waitForFunction(() => document.body.innerText.includes('Answer 1499.'));
          const box = tab.locator('input[type="search"]');

          // A message 1,080 records back — far past the tail — found, reached and marked.
          await box.fill('question 420:');
          await tab.waitForFunction(() => document.querySelector('.fy-chat-search__count')?.textContent === '1 of 1');
          await tab.waitForSelector('[data-search-current]');
          await framesSettled(tab);
          const placed = await tab.evaluate(() => {
            const row = document.querySelector('[data-search-current]') as HTMLElement;
            const scroller = document.querySelector('.fy-transcript') as HTMLElement;
            const r = row.getBoundingClientRect();
            const s = scroller.getBoundingClientRect();
            const registry = (CSS as unknown as { highlights?: Map<string, { size: number }> }).highlights;
            return {
              text: row.textContent ?? '',
              inView: r.top >= s.top && r.bottom <= s.bottom,
              painted: registry?.get('fy-search-current')?.size ?? 0,
            };
          });
          expect(placed.text).toContain('Question 420:');
          expect(placed.inView).toBe(true);
          expect(placed.painted).toBe(1);
          // Every filter stays visible inside its row as the phone wraps the controls.
          const filters = await tab.evaluate(() => {
            const clip = document.querySelector('.fy-chat-search__filters')!.getBoundingClientRect();
            return [...document.querySelectorAll('.fy-chat-search__chip')].map(chip => {
              const box = chip.getBoundingClientRect();
              return box.left >= clip.left && box.right <= clip.right;
            });
          });
          expect(filters.length).toBe(4);
          expect(filters.every(Boolean)).toBe(true);
          await shoot(tab, `${name}-${scheme}-search`);

          // Many matches: the newest first, Enter walks back, and every step stays on its own row.
          await box.fill('question 14');
          await tab.waitForFunction(() => document.querySelector('.fy-chat-search__count')?.textContent === '11 of 11');
          await box.press('Enter');
          await tab.waitForFunction(() => document.querySelector('.fy-chat-search__count')?.textContent === '10 of 11');
          await tab.waitForFunction(() =>
            document.querySelector('[data-search-current]')?.textContent?.includes('Question 1480:'),
          );
          await shoot(tab, `${name}-${scheme}-search-many`);
        } finally {
          await context.close();
        }
      }, 120_000);
});

declare global {
  interface Window {
    __holdOlder: () => void;
    __releaseOlder: () => void;
    __historyStatus: TranscriptHistoryStatus;
    __historyQuestions: () => readonly number[];
    __failOlder: () => void;
    __olderPresses: (false | null)[];
  }
}
