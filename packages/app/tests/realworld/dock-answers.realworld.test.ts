// Realworld: the answers row over the message box, in a real browser (Chrome's own layout). The machine's own layout and fonts decide the outcome.
// The scene is Agenda's `tests/integration/app/fixtures/dock-scene.tsx`: the real DockAnswers over a stand-in message box, made-up words.
// With FY_DOCK_DIR set it also saves pictures. Rows: edges and equal parts at 390 and 1280, a two-line label, stacked, the keyboard's height,
// the badge whole, 8 px clear of the box while the pile is scrolled, contrast of the words on the fill, 15 px words.
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
/** The folder the scene's builder runs in: the scene's own paths are relative to it. */
const sceneRoot = join(import.meta.dir, '../../../plugins/agenda/tests/integration/app');
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-dock-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/dock-scene.tsx'], {
    cwd: sceneRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the dock scene did not build (${code}): ${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(built.css, 'utf8');
  const js = await readFile(built.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body,#root{height:100%;margin:0}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const shots = process.env['FY_DOCK_DIR'] ?? '';
const photo = async (tab: Page, name: string): Promise<void> => {
  if (shots === '') return;
  await mkdir(shots, { recursive: true });
  await tab.screenshot({ path: join(shots, `${name}.jpg`), type: 'jpeg', quality: 88 });
};

interface Box {
  readonly l: number;
  readonly r: number;
  readonly t: number;
  readonly b: number;
  readonly w: number;
  readonly h: number;
}
interface Reading {
  readonly stack: boolean;
  readonly row: Box;
  readonly rowScrolls: boolean;
  readonly buttons: readonly Box[];
  readonly badge: Box | null;
  readonly box: Box;
  readonly viewportH: number;
  readonly fontPx: number;
  readonly plain: { readonly image: string; readonly radius: string; readonly shadow: string };
  readonly contrast: number;
}

const measure = async (tab: Page): Promise<Reading> =>
  await tab.evaluate(() => {
    const rect = (element: Element | null): Box => {
      const r = (element as Element).getBoundingClientRect();
      return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
    };
    const channels = (color: string): number[] => (color.match(/[\d.]+/gu) ?? []).slice(0, 3).map(Number);
    const luminance = ([r, g, b]: number[]): number => {
      const lin = (value: number): number => {
        const unit = (value ?? 0) / 255;
        return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(r as number) + 0.7152 * lin(g as number) + 0.0722 * lin(b as number);
    };
    const row = document.querySelector('.fy-dock-answers') as HTMLElement;
    const first = row.querySelector('[data-answer]') as HTMLElement;
    const style = getComputedStyle(first);
    const a = luminance(channels(style.color));
    const b = luminance(channels(style.backgroundColor));
    return {
      stack: row.hasAttribute('data-stack'),
      row: rect(row),
      rowScrolls: row.scrollHeight > row.clientHeight,
      buttons: [...row.querySelectorAll('[data-answer]')].map(rect),
      badge:
        row.querySelector('.fy-dock-answer__badge') === null ? null : rect(row.querySelector('.fy-dock-answer__badge')),
      box: rect(document.getElementById('box')),
      viewportH: window.innerHeight,
      plain: { image: style.backgroundImage, radius: style.borderRadius, shadow: style.boxShadow },
      fontPx: Number.parseFloat(getComputedStyle(first.querySelector('.fy-dock-answer__label') as Element).fontSize),
      contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
    };
  });

const LOOKS = ['style=paint&palette=watercolour&mode=dark', 'style=paint&palette=watercolour&mode=light'];
const open = async (width: number, height: number, set: string, look = LOOKS[0] as string) => {
  const context = await browser.newContext({ viewport: { width, height } });
  const tab = await context.newPage();
  await tab.goto(`http://127.0.0.1:${server?.port}/?set=${set}&${look}`);
  await tab.waitForSelector('[data-answer]');
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return { context, tab };
};
const within = (a: number, b: number, by = 1): void => {
  expect(Math.abs(a - b)).toBeLessThanOrEqual(by);
};

for (const [width, height] of [
  [390, 844],
  [1280, 800],
] as const)
  for (const look of LOOKS)
    it(`short answers are one row as wide as the box at ${width}, ${look.slice(-5)}: equal parts, 44 px, 15 px words, 4.5:1, badge whole`, async () => {
      const { context, tab } = await open(width, height, 'short', look);
      const m = await measure(tab);
      expect(m.stack).toBe(false);
      expect(new Set(m.buttons.map(b => Math.round(b.t))).size).toBe(1);
      within(m.buttons[0]?.l ?? 0, m.box.l);
      within(m.buttons.at(-1)?.r ?? 0, m.box.r);
      const widths = m.buttons.map(b => b.w);
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
      for (const b of m.buttons) expect(b.h).toBeGreaterThanOrEqual(44);
      expect(m.fontPx).toBeGreaterThanOrEqual(15);
      // The badge on one of them pushes no word down: the middle of all the words is one line, also where one label takes two lines.
      const words = await tab.evaluate(() =>
        [...document.querySelectorAll('.fy-dock-answer__label')].map(each => {
          const { top, height } = each.getBoundingClientRect();
          return top + height / 2;
        }),
      );
      expect(Math.max(...words) - Math.min(...words)).toBeLessThanOrEqual(1);
      expect(m.contrast).toBeGreaterThanOrEqual(4.5);
      // PLAIN in Paint too: no brush marks, 12 px corners, no inner shade.
      expect(m.plain).toEqual({ image: 'none', radius: '12px', shadow: 'none' });
      // "My pick" hangs on the upper edge of the second answer and is whole inside the row.
      expect(m.badge).not.toBeNull();
      expect(m.badge?.t ?? 0).toBeGreaterThanOrEqual(m.row.t);
      expect((m.badge?.t ?? 0) - m.row.t).toBeLessThanOrEqual(10);
      await photo(tab, `dock-short-${width}-${look.slice(-5)}`);
      await context.close();
    });

it('a label of two lines keeps the one row and grows its buttons alike', async () => {
  const { context, tab } = await open(390, 844, 'twoline');
  const m = await measure(tab);
  expect(m.stack).toBe(false);
  expect(new Set(m.buttons.map(b => Math.round(b.t))).size).toBe(1);
  within(m.buttons[0]?.h ?? 0, m.buttons[1]?.h ?? 0);
  expect(m.buttons[0]?.h ?? 0).toBeGreaterThan(44);
  // The badge of the picked answer ends above the first line of its words.
  const words = await tab.evaluate(
    () =>
      (
        document.querySelector('.fy-dock-answer:has(.fy-dock-answer__badge) .fy-dock-answer__label') as Element
      ).getBoundingClientRect().top,
  );
  expect(m.badge?.b ?? 0).toBeLessThanOrEqual(words);
  within(m.buttons[0]?.l ?? 0, m.box.l);
  within(m.buttons.at(-1)?.r ?? 0, m.box.r);
  await photo(tab, 'dock-twoline-390');
  await context.close();
});

it('one answer has no "My pick" badge', async () => {
  const { context, tab } = await open(390, 844, 'one');
  expect((await measure(tab)).badge).toBeNull();
  await context.close();
});

it('three long answers at 390 with the keyboard up stand under each other, whole width, 11 px apart, in a row that scrolls', async () => {
  const { context, tab } = await open(390, 400, 'long');
  const m = await measure(tab);
  expect(m.stack).toBe(true);
  expect(m.rowScrolls).toBe(true);
  expect(new Set(m.buttons.map(b => Math.round(b.t))).size).toBe(3);
  for (const b of m.buttons) {
    within(b.l, m.box.l);
    within(b.r, m.box.r);
  }
  expect(m.row.h).toBeLessThanOrEqual(m.viewportH * 0.4 + 1);
  // 11 px between the answers that are both in sight.
  within((m.buttons[1]?.t ?? 0) - (m.buttons[0]?.b ?? 0), 11);
  // The 8 px between the pile and the box stand outside the scroll: at the top and half way down.
  expect(m.box.t - m.row.b).toBeGreaterThanOrEqual(8);
  await tab.evaluate(() => {
    const row = document.querySelector('.fy-dock-answers') as HTMLElement;
    row.scrollTop = (row.scrollHeight - row.clientHeight) / 2;
  });
  const half = await measure(tab);
  expect(half.box.t - half.row.b).toBeGreaterThanOrEqual(8);
  // The pick is the FIRST answer here: its badge is whole at the top of the pile (the row's own room above it).
  expect(m.badge).not.toBeNull();
  expect((m.badge?.t ?? 0) - m.row.t).toBeGreaterThanOrEqual(0);
  await photo(tab, 'dock-long-390-keyboard');
  await context.close();
});

it('a long label stacks on a phone and a wider window brings the one row back', async () => {
  const { context, tab } = await open(390, 844, 'two');
  expect((await measure(tab)).stack).toBe(true);
  await tab.setViewportSize({ width: 1280, height: 800 });
  await tab.waitForFunction(() => !document.querySelector('.fy-dock-answers')?.hasAttribute('data-stack'));
  const m = await measure(tab);
  expect(new Set(m.buttons.map(b => Math.round(b.t))).size).toBe(1);
  within(m.buttons[0]?.l ?? 0, m.box.l);
  within(m.buttons.at(-1)?.r ?? 0, m.box.r);
  await context.close();
});
