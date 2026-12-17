/**
 * WORK TEXT IS DURIAN HYPERMEDIA, in a real browser: a task's spec (table, `&F4` reference, a `terminal` part and a
 * `fy-render` fence) and an agenda tab rewritten since it was read (with its two versions), at phone 390 and laptop 1440,
 * light and dark. Set `FY_BOARD_APP_SHOTS_DIR` to keep `<viewport>-<scheme>-<scene>.png`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
/** Conversation's package folder: Durian's stylesheet and the app's theme for it (a scene is not built by Vite, which makes them in the app). */
const conversationRoot = resolve(packageRoot, '../../../../conversation');
const hypermediaCss = async (): Promise<string> => {
  const root = dirname(createRequire(join(conversationRoot, 'package.json')).resolve('durian-hypermedia/package.json'));
  const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
  return `${buildCss()}\n${await readFile(join(conversationRoot, 'app/hypermedia/dh-theme.css'), 'utf8')}`;
};
const shotsDir = process.env.FY_BOARD_APP_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-work-prose-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/work-prose-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the Work prose scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}\n${await hypermediaCss()}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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

const VIEWPORTS = [
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
  { name: 'laptop', viewport: { width: 1_440, height: 900 }, deviceScaleFactor: 1 },
] as const;

/**
 * Holds the Durian worker's work until `window.releaseParse()`, so the stand-in is the page for as long as a test likes,
 * and records what a reader could SEE move: every layout shift the browser reports, and the top of the task's "Depends on"
 * section at each frame the task body is visible.
 */
const HOLD_AND_WATCH = `
  (() => {
    const WorkerBase = window.Worker;
    const held = [];
    let hold = true;
    window.releaseParse = () => {
      hold = false;
      for (const send of held.splice(0)) send();
    };
    window.Worker = class HeldWorker extends WorkerBase {
      constructor(url, options) {
        super(url, options);
        this.delayed = options && options.name === 'fy-durian';
      }
      postMessage(message, ...rest) {
        if (hold && this.delayed) held.push(() => super.postMessage(message, ...rest));
        else super.postMessage(message, ...rest);
      }
    };
    window.shifts = [];
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.shifts.push(entry.value);
    }).observe({ type: 'layout-shift', buffered: true });
    window.seenTops = [];
    const tick = () => {
      const body = document.querySelector('.fy-board-detail__content');
      const next = document.querySelector('[data-section="depends"]');
      if (body && next && getComputedStyle(body).visibility !== 'hidden') window.seenTops.push(next.getBoundingClientRect().top);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })();
`;

const open = async (
  name: 'phone' | 'laptop',
  scheme: 'light' | 'dark',
  query: string,
  hold = false,
): Promise<{ tab: Page; close: () => Promise<void> }> => {
  const viewport = VIEWPORTS.find(entry => entry.name === name) ?? VIEWPORTS[0];
  const context = await browser.newContext({
    viewport: viewport.viewport,
    colorScheme: scheme,
    deviceScaleFactor: viewport.deviceScaleFactor,
    hasTouch: name === 'phone',
    isMobile: name === 'phone',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  if (hold) await context.addInitScript(HOLD_AND_WATCH);
  const tab = await context.newPage();
  await tab.goto(`${origin}/?theme=studio-${scheme}${query}`);
  return { tab, close: async () => await context.close() };
};

/** Nothing sticks out sideways: the page does not scroll horizontally. */
const fitsWidth = async (tab: Page): Promise<boolean> =>
  await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

describe('Work text drawn by Durian hypermedia', () => {
  for (const { name } of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const) {
      it(`draws a task spec with a table, a reference and a fence (${name}, ${scheme})`, async () => {
        const { tab, close } = await open(name, scheme, '&scene=task');
        try {
          await tab.waitForSelector('[data-work-document] .fy-hm table');
          const doc = tab.locator('[data-work-document]');
          expect(await doc.innerText()).toContain('Misses');
          // The terminal part draws; the fy-render fence stays code (this surface lends no door).
          expect(await doc.locator('[data-dh-part="terminal"]').count()).toBe(1);
          expect(await doc.locator('[data-dh-part="fy-render"] pre').count()).toBe(1);
          expect(await doc.locator('a[data-fy-reference]').count()).toBeGreaterThan(0);
          // The proved reference is a real address on THIS machine, so a new tab or a middle click opens the task itself.
          const reference = doc.locator('a[data-fy-reference]').first();
          expect(await reference.getAttribute('href')).toBe('/d/scene-machine/board/F4');
          // A modified click is the browser's own (never taken); every use of the glossary's term is marked in the prose only.
          const prevented = await reference.evaluate(link => {
            const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
            link.dispatchEvent(event);
            return event.defaultPrevented;
          });
          expect(prevented).toBe(false);
          // Both uses in the prose ("every cache hit", "the cache key"); the terminal's own "cache" and the headings stay as written.
          const marks = await tab.$$eval('.fy-term > .fy-term__word', words => words.map(word => word.textContent));
          expect(marks).toEqual(['cache', 'cache']);
          expect(await doc.locator('[data-dh-part] .fy-term, h1 .fy-term, h2 .fy-term, h3 .fy-term').count()).toBe(0);
          expect(await fitsWidth(tab)).toBe(true);
          // The terminal types its lines in; the picture is taken once the last one is there.
          await tab.waitForFunction(() =>
            (document.querySelector('[data-dh-part="terminal"]') as HTMLElement | null)?.innerText.includes('plan'),
          );
          await doc.scrollIntoViewIfNeeded();
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}-${scheme}-task-spec.png`) });
        } finally {
          await close();
        }
      }, 60_000);

      it(`draws an agenda tab rewritten since it was read, and its two versions (${name}, ${scheme})`, async () => {
        const { tab, close } = await open(name, scheme, '&scene=agenda&changed=1');
        try {
          await tab.waitForSelector('[data-work-changed]');
          await tab.getByRole('button', { name: 'Show changes' }).click();
          await tab.waitForSelector('[data-rendered-side="old"]');
          await tab.waitForSelector('[data-rendered-side="old"] .dh-doc');
          await tab.waitForSelector('[data-rendered-side="new"] .dh-doc table');
          // The scene lends the chat's fence door; Work text still draws the fence as code, and proves its reference.
          expect(await tab.locator('[data-door-drawn]').count()).toBe(0);
          expect(await tab.locator('[data-rendered-side="new"] [data-dh-part="fy-render"] pre').count()).toBe(1);
          expect(await tab.locator('[data-rendered-side="new"] a[data-fy-reference]').count()).toBe(1);
          expect(await fitsWidth(tab)).toBe(true);
          const sides = await tab.$$eval('[data-rendered-side]', items =>
            items.map(item => ({
              side: item.getAttribute('data-rendered-side'),
              top: item.getBoundingClientRect().top,
              left: item.getBoundingClientRect().left,
            })),
          );
          const newer = sides.find(entry => entry.side === 'new');
          const older = sides.find(entry => entry.side === 'old');
          // Phone: stacked, the new text first. Laptop: side by side, the old one on the left.
          if (name === 'phone') expect((newer?.top ?? 0) < (older?.top ?? 0)).toBe(true);
          else expect((older?.left ?? 0) < (newer?.left ?? 0)).toBe(true);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}-${scheme}-agenda-changed.png`) });
        } finally {
          await close();
        }
      }, 60_000);
    }

  for (const { name } of VIEWPORTS)
    it(`shows a task in one step, whatever the worker does: nothing is held back and nothing moves (${name})`, async () => {
      // The worker is held for ever: a text this small is not read in it, so it has no part in what the reader sees.
      const { tab, close } = await open(name, 'light', '&scene=task', true);
      try {
        await tab.waitForSelector('[data-work-document] .dh-doc table');
        // No stage, no stand-in, nothing pending: the finished document was the first thing drawn.
        expect(await tab.locator('[data-work-staged], [data-fy-hm-pending], .fy-hm-plain').count()).toBe(0);
        await tab.waitForTimeout(1_500);
        const seen = await tab.evaluate(() => ({
          tops: (window as unknown as { seenTops: number[] }).seenTops,
          shifts: (window as unknown as { shifts: number[] }).shifts,
        }));
        expect(seen.tops.length).toBeGreaterThan(5);
        // "Depends on" never moved, from the first frame it could be seen (after the patience of a stage would have run out too),
        // and the browser counted no layout shift.
        expect(Math.max(...seen.tops) - Math.min(...seen.tops)).toBeLessThanOrEqual(1);
        expect(seen.shifts.reduce((sum, value) => sum + value, 0)).toBeLessThan(0.001);
        expect(await fitsWidth(tab)).toBe(true);
      } finally {
        await close();
      }
    }, 60_000);

  for (const { name, viewport } of VIEWPORTS)
    it(`opens a glossary tip, closes it and opens it again, always inside the screen and the prose (${name})`, async () => {
      const { tab, close } = await open(name, 'light', '&scene=task');
      try {
        await tab.waitForSelector('.fy-term__word');
        const box = tab.locator('[data-work-document] .fy-hm').first();
        const words = tab.locator('.fy-term__word');
        const edges = async (): Promise<{ right: number; left: number; box: number; boxLeft: number }> =>
          await tab.evaluate(() => {
            const tip = document.querySelector('.fy-term__tip')?.getBoundingClientRect();
            const prose = document.querySelector('[data-work-document] .fy-hm')?.getBoundingClientRect();
            return {
              right: tip?.right ?? -1,
              left: tip?.left ?? -1,
              box: prose?.right ?? -1,
              boxLeft: prose?.left ?? -1,
            };
          });
        await box.scrollIntoViewIfNeeded();
        // The second use sits further along its line than the first: open, close and open again, on each of them.
        for (const at of [1, 0]) {
          const word = words.nth(at);
          await word.scrollIntoViewIfNeeded();
          const placements: number[] = [];
          for (let round = 0; round < 3; round++) {
            await word.click();
            await tab.waitForSelector('.fy-term__tip');
            const now = await edges();
            expect(now.right).toBeLessThanOrEqual(viewport.width);
            expect(now.right).toBeLessThanOrEqual(now.box + 1);
            expect(now.left).toBeGreaterThanOrEqual(now.boxLeft - 1);
            placements.push(Math.round(now.left));
            if (shotsDir !== '' && round === 2)
              await tab.screenshot({ path: join(shotsDir, `${name}-light-tip-${String(at)}.png`) });
            await word.click();
            expect(await tab.locator('.fy-term__tip').count()).toBe(0);
          }
          // Every opening is placed exactly where the first one was.
          expect(new Set(placements).size).toBe(1);
        }
        expect(await fitsWidth(tab)).toBe(true);
      } finally {
        await close();
      }
    }, 60_000);
});
