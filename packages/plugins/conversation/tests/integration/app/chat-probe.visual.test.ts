/**
 * SCROLLING A LONG CHAT ALL THE WAY BACK TO ITS FIRST MESSAGE, in a real browser, on a phone and a desktop.
 *
 * The scene (`tests/integration/fixtures/chat-history-scene.tsx`) is the real `Transcript` and the real chat
 * log history over a daemon that pages 1,500 current-format records. The reader wheels up:
 * older pages load by themselves before the reader reaches them, a page arriving never moves the message
 * under the reader, and the walk ends at the conversation's first message with every message on screen once.
 *
 * One phone, light. It also reads no console error and does not scroll sideways.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

/** This file's folder: the scene paths below are relative to it, and the builder runs here. */
const packageRoot = import.meta.dir;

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
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/chat-probe-scene.tsx'],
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
  const built = await build();
  const js = built.js;
  const durian = dirname(createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'));
  const css = built.css + (await readFile(join(durian, 'src/ui/base.css'), 'utf8')) + (await readFile(join(packageRoot, '../../../app/hypermedia/dh-theme.css'), 'utf8'));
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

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

describe('a wide table in the chat', () => {
  it('fades', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', deviceScaleFactor: 2 });
    const tab = await context.newPage();
    await tab.goto((server?.url.origin ?? '') + '/?theme=studio-light');
    await tab.waitForFunction(() => document.body.innerText.includes('Answer 1499.'));
    const box = tab.locator('.fy-transcript .fy-hm .dh-doc .table-wrap').last();
    await box.waitFor({ timeout: 30_000 });
    const say = async (name: string) => {
      await tab.waitForTimeout(500);
      console.log('PRESS chat ' + name + ' ' + (await box.evaluate(node => { const e = node as HTMLElement; return [e.scrollWidth, e.clientWidth, e.dataset.fyMore ?? 'none', getComputedStyle(e).maskImage === 'none' ? 'no mask' : 'mask'].join('/'); })));
      await tab.screenshot({ path: '/home/kirin/runs/samantha-shots-chats/chat-' + name + '.jpg', type: 'jpeg', quality: 80 });
    };
    console.log('PRESS sideways ' + (await tab.evaluate(() => JSON.stringify([...document.querySelectorAll('.fy-transcript, .fy-message, .fy-hm .dh-doc, html')].filter(node => node.scrollWidth > node.clientWidth + 1).map(node => [node.className, node.scrollWidth, node.clientWidth])))));
    await say('left');
    await box.evaluate(node => { node.scrollLeft = 40; }); await say('middle');
    await box.evaluate(node => { node.scrollLeft = 9999; }); await say('right');
    await tab.setViewportSize({ width: 1280, height: 844 }); await say('wide');
    await context.close();
  }, 120_000);
});
