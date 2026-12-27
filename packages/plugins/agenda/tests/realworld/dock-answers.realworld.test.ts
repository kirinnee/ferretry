// Realworld: the answers row in a real browser (Chrome's own layout), on a scene of the real DockAnswers over a stand-in message box.
// The scene is `tests/integration/app/fixtures/dock-scene.tsx` (made-up words). One row as wide as the box, a long label stacks, a wider window
// brings the one row back, stacked answers scroll inside a greatest height and keep 8 px between them and the box.
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

/** The folder the scene's builder runs in: the scene's own paths are relative to it. */
setDefaultTimeout(120_000);
const packageRoot = join(import.meta.dir, '../integration/app');
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-dock-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/dock-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`scene did not build: ${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8');
  const js = await readFile(m.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body,#root{height:100%;margin:0}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: r => {
      const p = new URL(r.url).pathname;
      if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('no', { status: 404 });
    },
  });
}, 240_000);
afterAll(async () => {
  server?.stop(true);
  if (directory) await rm(directory, { force: true, recursive: true });
});

const out = process.env['FY_DOCK_DIR'] ?? '';
const measure = (tab: import('playwright-core').Page) =>
  tab.evaluate(() => {
    const rect = (e: Element | null) => {
      const r = e!.getBoundingClientRect();
      return {
        l: Math.round(r.left),
        r: Math.round(r.right),
        t: Math.round(r.top),
        w: Math.round(r.width * 10) / 10,
        h: Math.round(r.height),
      };
    };
    const row = document.querySelector('.fy-dock-answers') as HTMLElement;
    return {
      stack: row.hasAttribute('data-stack'),
      row: rect(row),
      rowScrolls: row.scrollHeight > row.clientHeight,
      buttons: [...row.querySelectorAll('[data-answer]')].map(rect),
      box: rect(document.getElementById('box')),
      viewportH: window.innerHeight,
    };
  });
const open = async (width: number, height: number, set: string) => {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const tab = await ctx.newPage();
  await tab.goto(`http://127.0.0.1:${server?.port}/?set=${set}`);
  await tab.waitForSelector('[data-answer]');
  await tab.evaluate(() => new Promise<void>(d => requestAnimationFrame(() => requestAnimationFrame(() => d()))));
  return { ctx, tab };
};

for (const [name, width, height] of [
  ['390', 390, 844],
  ['1280', 1280, 800],
] as const)
  it(`short answers are one row as wide as the box at ${name}`, async () => {
    const { ctx, tab } = await open(width, height, 'short');
    const m = await measure(tab);
    console.log(`DOCK-ROW ${name} ${JSON.stringify(m)}`);
    expect(m.stack).toBe(false);
    expect(new Set(m.buttons.map(b => b.t)).size).toBe(1);
    expect(Math.abs((m.buttons[0]?.l ?? 0) - m.box.l)).toBeLessThanOrEqual(1);
    expect(Math.abs((m.buttons.at(-1)?.r ?? 0) - m.box.r)).toBeLessThanOrEqual(1);
    const widths = m.buttons.map(b => b.w);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    for (const b of m.buttons) expect(b.h).toBeGreaterThanOrEqual(44);
    if (out) {
      await mkdir(out, { recursive: true });
      await tab.screenshot({ path: join(out, `dock-short-${name}.jpg`), type: 'jpeg', quality: 88 });
    }
    await ctx.close();
  }, 120_000);

it('three long answers at 390 with the keyboard up stand under each other, whole width, in a row that scrolls', async () => {
  const { ctx, tab } = await open(390, 400, 'long');
  const m = await measure(tab);
  console.log(`DOCK-STACK 390x400 ${JSON.stringify(m)}`);
  expect(m.stack).toBe(true);
  expect(m.rowScrolls).toBe(true);
  expect(new Set(m.buttons.map(b => b.t)).size).toBe(3);
  for (const b of m.buttons) {
    expect(Math.abs(b.l - m.box.l)).toBeLessThanOrEqual(1);
    expect(Math.abs(b.r - m.box.r)).toBeLessThanOrEqual(1);
  }
  expect(m.row.h).toBeLessThanOrEqual(m.viewportH * 0.4 + 1);
  // The 8 px between the answers and the box stand OUTSIDE the scrolling part, so a half button never touches the box.
  expect(m.box.t - (m.row.t + m.row.h)).toBeGreaterThanOrEqual(8);
  if (out) {
    await mkdir(out, { recursive: true });
    await tab.screenshot({ path: join(out, 'dock-long-390-keyboard.jpg'), type: 'jpeg', quality: 88 });
  }
  await ctx.close();
}, 120_000);

it('a long label stacks on a phone and a wider window brings the one row back', async () => {
  const { ctx, tab } = await open(390, 844, 'two');
  expect((await measure(tab)).stack).toBe(true);
  await tab.setViewportSize({ width: 1280, height: 800 });
  await tab.waitForFunction(() => !document.querySelector('.fy-dock-answers')!.hasAttribute('data-stack'));
  const m = await measure(tab);
  console.log(`DOCK-WIDE 1280 ${JSON.stringify(m)}`);
  expect(new Set(m.buttons.map(b => b.t)).size).toBe(1);
  await ctx.close();
}, 120_000);
