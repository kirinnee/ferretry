/**
 * A CHAT OF 2,000 MESSAGES WITH ONE PROCESSOR ON, in real Chromium on the build a page is given: the REAL `Transcript` over
 * 1,000 user and 1,000 assistant rows (`fixtures/plugin-text-scene.tsx`), one plugin registered for `ferret-message`, its bus
 * answering after a short wait as a plugin frame does. The claims:
 *
 *   - while the reader scrolls through the whole chat, the browser reports NO long task (over 50 ms) with the plugin on;
 *   - only rows that were on screen were ever offered to the plugin (far fewer asks than assistant rows);
 *   - the rows that were on screen are drawn processed, each marked with the plugin that changed it.
 *
 * The same walk with the plugin off is measured beside it and printed, so a long task the chat has on its own is never put on
 * the plugin. The speed claim lives in this tier (tests/perf), never in an integration test.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { fyRenderIntegrationFixture } from '../../../integration/app/support/fy-render-integration-fixture.ts';
import { buildViteScene, type ViteScene } from '../../../support/vite-scene.ts';

const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; }
  .scene-chat .fy-chat-log { flex: 1 1 0; }
`;
const TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

let browser: Browser;
let scene: ViteScene;
let server: ReturnType<typeof Bun.serve> | undefined;
let origin = '';

beforeAll(async () => {
  browser = await sharedChromium();
  const headers = await readFile(resolve(import.meta.dir, '../../../../../../app/public/_headers'), 'utf8');
  const policy =
    headers
      .split('\n')
      .find(line => line.trim().startsWith('Content-Security-Policy:'))
      ?.trim()
      .slice('Content-Security-Policy:'.length)
      .trim() ?? '';
  scene = await buildViteScene({
    entry: resolve(import.meta.dir, 'fixtures/plugin-text-vite-scene.tsx'),
    runs: 'plugin-text-scene.tsx',
  });
  const fixture = await fyRenderIntegrationFixture();
  const css = `${fixture.appCss}\n${SCENE_CSS}`;
  const sheets = scene.styles.map(name => `<link rel="stylesheet" href="/${name}">`).join('');
  const page = `<!doctype html><html lang="en" data-theme="studio-light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css">${sheets}</head><body class="bg-bg text-fg"><div id="root"></div>${scene.scripts.map(name => `<script type="module" src="/${name}"></script>`).join('')}</body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      const secured = (body: string | Blob, type: string): Response =>
        new Response(body, { headers: { 'content-security-policy': policy, 'content-type': type } });
      if (path === '/') return secured(page, 'text/html; charset=utf-8');
      if (path === '/app.css') return secured(css, TYPES['.css'] ?? '');
      const built = scene.files.get(path.slice(1));
      return built === undefined
        ? new Response('not here', { status: 404 })
        : secured(built, TYPES[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream');
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
}, 280_000);

afterAll(async () => {
  await server?.stop(true);
});

interface Walk {
  readonly longTasks: readonly number[];
  readonly asked: number;
  readonly marked: number;
  readonly processedRowsAtEnd: number;
  /** How far the REAL scroller moved over the walk (px), the most it could move, and a screen's height. */
  readonly travelled: number;
  readonly span: number;
  readonly screen: number;
  /** Where the scroller ended (px from the top): 0 = the first message. */
  readonly endTop: number;
}

/** Opens the chat, lets it settle, then scrolls through all of it in steps; answers the long tasks of the walk alone. */
const walk = async (plugin: 'on' | 'off', width: number): Promise<Walk> => {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height: 800 } });
  const page = await context.newPage();
  const seen: string[] = [];
  page.on('pageerror', error => seen.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error') seen.push(`console: ${message.text()}`);
  });
  await page.goto(`${origin}/?plugin=${plugin}`);
  await page
    .waitForFunction(() => (window as unknown as { fyScene?: { ready: boolean } }).fyScene?.ready === true, undefined, {
      timeout: 60_000,
    })
    .catch(error => {
      throw new Error(`the scene never drew: ${String(error)}\n${seen.slice(0, 8).join('\n')}`);
    });
  // Quiet first: the page's own first draw is not the walk. The transcript WINDOWS its rows (about 24 are mounted at a time, measured: rows=24
  // runs=48 on a 2,000-message chat), so the settled state is "every row that is mounted is a drawn document" and never "2,000 paragraphs in the page":
  // that count can never be reached, and this wait used to run its whole 120 s in each of the two tests, then again in the blocking re-run
  // (CI: 240 s a try, the file that ended every nightly perf job unfinished). A row the walk mounts later is a drawn document or a pending
  // plain text exactly as in the product, and the walk measures that.
  await page.waitForFunction(
    () => {
      const rows = document.querySelectorAll('[data-fy-hypermedia]').length;
      return rows > 0 && document.querySelectorAll('.dh-doc').length >= rows;
    },
    undefined,
    { timeout: 120_000 },
  );
  await page.waitForTimeout(2_500);
  const before = await page.evaluate(
    () => (window as unknown as { fyScene: { longTasks: number[] } }).fyScene.longTasks.length,
  );
  let marked = 0;
  // THE WALK IS REAL INPUT ON THE REAL SCROLLER. `.fy-chat-log` does not scroll (a grid with min-height 0); the transcript's own
  // `.fy-transcript` does, and a scripted scrollTop does not detach follow-the-bottom, so the walk is wheel events over that element.
  const metrics = () =>
    page.evaluate(() =>
      (
        window as unknown as { fyScene: { scroller(): { top: number; max: number; height: number } } }
      ).fyScene.scroller(),
    );
  const start = await metrics();
  const box = await page.locator('.fy-transcript').boundingBox();
  if (box === null) throw new Error('the transcript scroller is not on the page');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  let travelled = 0;
  let previous = start.top;
  for (let step = 20; step >= 0; step -= 1) {
    const now = await metrics();
    await page.mouse.wheel(0, Math.round(now.max * (step / 20) - now.top));
    await page.waitForTimeout(250);
    const after = await metrics();
    travelled += Math.abs(after.top - previous);
    previous = after.top;
    marked = Math.max(
      marked,
      await page.evaluate(() => (window as unknown as { fyScene: { count(): number } }).fyScene.count()),
    );
  }
  await page.waitForTimeout(1_000);
  const result = await page.evaluate(() => {
    const scene = (window as unknown as { fyScene: { longTasks: number[]; asked: number; count(): number } }).fyScene;
    return { longTasks: [...scene.longTasks], asked: scene.asked, processedRowsAtEnd: scene.count() };
  });
  const end = await metrics();
  const diag = await page.evaluate(
    () =>
      `rows=${String(document.querySelectorAll('[data-fy-hypermedia]').length)} runs=${String(document.querySelectorAll('.dh-doc p').length)} waiting=${String(document.querySelectorAll('[data-plugin-text="waiting"]').length)} offered=${String(document.querySelectorAll('[data-plugin-text="offered"]').length)}`,
  );
  console.log(`plugin-text diag ${plugin} ${String(width)}px ${diag} ${seen.slice(0, 3).join(' | ')}`);
  await context.close();
  return {
    longTasks: result.longTasks.slice(before),
    asked: result.asked,
    marked,
    processedRowsAtEnd: result.processedRowsAtEnd,
    travelled,
    span: start.max,
    screen: start.height,
    endTop: end.top,
  };
};

describe('2,000 messages with one processor on', () => {
  for (const width of [390, 1_280]) {
    it(`${String(width)} px: scrolling the whole chat makes no long task, and only rows that were on screen were offered`, async () => {
      const off = await walk('off', width);
      const on = await walk('on', width);
      console.log(
        `plugin-text ${String(width)}px: long tasks off=${JSON.stringify(off.longTasks)} on=${JSON.stringify(on.longTasks)} asked=${String(on.asked)} marked-at-once(max)=${String(on.marked)} walk: travelled=${String(Math.round(on.travelled))} of span=${String(Math.round(on.span))} px, screen=${String(on.screen)}, ended at top=${String(Math.round(on.endTop))}`,
      );
      // THE WALK MOVED. A still page would pass "no long task" and measure nothing: the real scroller must have travelled most of its length
      // (at least 5 screens and half its span) and ended at the first message, with and without the plugin.
      for (const run of [off, on]) {
        expect(run.span, 'the chat is much longer than a screen').toBeGreaterThan(run.screen * 5);
        expect(run.travelled, 'the walk moved the transcript').toBeGreaterThan(run.span / 2);
        expect(run.endTop, 'the walk reached the first message').toBeLessThan(run.screen);
      }
      expect(on.longTasks.filter(duration => duration > 50)).toEqual([]);
      // 1,000 assistant rows with three runs each: far fewer asks than that means rows nobody reached were never sent.
      expect(on.asked).toBeGreaterThan(0);
      expect(on.asked).toBeLessThan(1_500);
      expect(on.marked).toBeGreaterThan(0);
      expect(off.asked).toBe(0);
    }, 240_000);
  }
});
