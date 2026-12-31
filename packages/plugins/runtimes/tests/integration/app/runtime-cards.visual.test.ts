/**
 * THE RUNTIME CARDS OF NEW FERRET, in a real browser over fake data with made-up names (`fixtures/runtime-cards-scene.tsx`): the same three lines
 * at the same places on every card, the cards of a row one height, the columns decided by the room of the BOX (not the window), nothing cut with dots and
 * no two texts on top of each other, at 390, 768, 1280 and in a side panel of 360 on a wide screen, light and dark. Measured by boxes.
 * With `FY_PICTURES=<dir>` each case also leaves a picture there for a person to look at.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const packageRoot = import.meta.dir;
const pictures = process.env.FY_PICTURES;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-runtime-cards-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/runtime-cards-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the runtime cards scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      if (url.pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  if (pictures !== undefined) await mkdir(pictures, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Size {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
  /** The box that holds the cards, as the page is told (`full` is the window's own width). */
  readonly box: string;
  readonly columns: number;
}
const SIZES: readonly Size[] = [
  { name: '390', width: 390, height: 900, phone: true, box: 'full', columns: 1 },
  { name: '768', width: 768, height: 900, phone: false, box: 'full', columns: 2 },
  { name: '1280', width: 1280, height: 900, phone: false, box: '1000', columns: 3 },
  { name: 'panel360', width: 1280, height: 900, phone: false, box: '360', columns: 1 },
];

const open = async (size: Size, theme: 'light' | 'dark') => {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.phone ? 2 : 1,
    hasTouch: size.phone,
    isMobile: size.phone,
    colorScheme: theme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  await tab.goto(`${origin}/?box=${size.box}&theme=studio-${theme}`);
  await tab.waitForSelector('[data-runtime-tile]');
  await tab.waitForTimeout(300);
  return { context, tab };
};

/** What the page measures by boxes: where each card and each of its parts stands, whether any text is cut, and whether two texts overlap. */
const measure = async (tab: Page) =>
  await tab.evaluate(() => {
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      };
    };
    const tiles = [...document.querySelectorAll<HTMLElement>('[data-runtime-tile]')];
    const cards = tiles.map(tile => {
      const parts = Object.fromEntries(
        ['name', 'left', 'second', 'bar', 'refill', 'problem'].flatMap(part => {
          const element = tile.querySelector(`.fy-rt-card__${part}`);
          return element === null ? [] : [[part, rect(element)] as const];
        }),
      );
      const texts = ['name', 'left', 'second', 'refill', 'problem'].flatMap(part => {
        const element = tile.querySelector(`.fy-rt-card__${part}`);
        if (element === null) return [];
        const range = document.createRange();
        range.selectNodeContents(element);
        return [{ part, ...rect(range as unknown as Element) }];
      });
      const overlaps: string[] = [];
      for (let first = 0; first < texts.length; first += 1)
        for (let second = first + 1; second < texts.length; second += 1) {
          const a = texts[first];
          const b = texts[second];
          if (a === undefined || b === undefined) continue;
          if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5)
            overlaps.push(`${a.part}/${b.part}`);
        }
      const cut = [...tile.querySelectorAll<HTMLElement>('[class*="fy-rt-card__"]')].filter(
        element => element.scrollWidth > element.clientWidth + 1,
      ).length;
      const inside = texts.every(
        text =>
          text.left >= tile.getBoundingClientRect().left - 1 && text.right <= tile.getBoundingClientRect().right + 1,
      );
      return {
        wrapper: tile.dataset.runtimeTile ?? '',
        box: rect(tile),
        parts,
        overlaps,
        cut,
        inside,
        left: tile.querySelector('.fy-rt-card__left')?.textContent ?? '',
        second: tile.querySelector('.fy-rt-card__second')?.textContent ?? '',
        name: tile.querySelector('.fy-rt-card__name')?.textContent ?? '',
        unknownBar: tile.querySelector('.fy-usage-bar__track')?.hasAttribute('data-unknown') ?? false,
      };
    });
    return {
      cards,
      pageOverflowsX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      holder: rect(document.querySelector('.fy-rt-box') as Element),
    };
  });

for (const theme of ['light', 'dark'] as const)
  for (const size of SIZES)
    it(`cards at ${size.name}, ${theme}: one height, columns by the box, no two texts on top of each other, nothing cut`, async () => {
      const { context, tab } = await open(size, theme);
      try {
        const seen = await measure(tab);
        expect(seen.cards.length, 'seven can start, one is folded').toBe(7);
        expect(seen.pageOverflowsX, 'no sideways scroll').toBe(false);
        // The columns the box asks for.
        const columns = new Set(seen.cards.map(card => Math.round(card.box.left))).size;
        expect(columns, `${size.name}: columns by the box`).toBe(size.columns);
        // The cards of one row are one height; a row is as high as its own tallest, and one long name does not make every card tall.
        const byRow = new Map<number, number[]>();
        for (const card of seen.cards)
          byRow.set(Math.round(card.box.top), [
            ...(byRow.get(Math.round(card.box.top)) ?? []),
            Math.round(card.box.height),
          ]);
        for (const [, heights] of byRow) expect(new Set(heights).size, 'one height in a row').toBe(1);
        const rowHeights = [...byRow.values()].map(heights => heights[0] ?? 0);
        if (size.columns === 1 || size.name === '768')
          expect(new Set(rowHeights).size, 'a long name makes only its own row tall').toBeGreaterThan(1);
        for (const card of seen.cards) {
          expect(card.overlaps, `${card.wrapper}: texts on top of each other`).toEqual([]);
          expect(card.cut, `${card.wrapper}: a part is cut`).toBe(0);
          expect(card.inside, `${card.wrapper}: its words lie inside its card`).toBe(true);
          // The three lines at the same places: the name's top, then the model line under it, then the bar under that.
          const { name, left, second, bar } = card.parts as Record<
            string,
            { top: number; bottom: number; left: number; right: number }
          >;
          expect(name && left && second && bar, `${card.wrapper}: the lines`).toBeTruthy();
          if (name && left && second && bar) {
            expect(name.right, `${card.wrapper}: the name is never under the number`).toBeLessThanOrEqual(
              left.left + 1,
            );
            expect(second.top).toBeGreaterThanOrEqual(Math.min(name.bottom, left.bottom) - 1);
            expect(bar.top).toBeGreaterThanOrEqual(second.bottom - 1);
          }
        }
        // The bars of one row stand at one height (the same places on every card).
        const rows = new Map<number, number[]>();
        for (const card of seen.cards)
          rows.set(Math.round(card.box.top), [
            ...(rows.get(Math.round(card.box.top)) ?? []),
            Math.round(card.parts.bar?.top ?? 0),
          ]);
        for (const [, tops] of rows) expect(new Set(tops).size, 'the bars of a row line up').toBe(1);
        // The cases: nothing read, and the long model in words.
        const spare = seen.cards.find(card => card.wrapper === 'codex-spare');
        expect(spare?.left).toBe('Not read yet');
        expect(spare?.unknownBar).toBe(true);
        expect(seen.cards.find(card => card.wrapper === 'codex-flash')?.second).toContain(
          'MiniMax M3.1 Flash (preview)',
        );
        expect(seen.cards.find(card => card.wrapper === 'claude-again')?.left).toBeTruthy();
        // The order: most left first, those not read after them.
        const order = seen.cards.map(card => card.wrapper);
        expect(order.at(-1), 'the one nobody read comes last').toBe('codex-spare');
        if (pictures !== undefined)
          await tab.screenshot({ path: join(pictures, `cards-${size.name}-${theme}.png`), fullPage: true });
      } finally {
        await context.close();
      }
    });

it('a card is chosen by the keyboard: one Tab stop, the arrows move the choice and the focus together, and the focus is drawn', async () => {
  const { context, tab } = await open(SIZES[1] as Size, 'light');
  try {
    await tab.keyboard.press('Tab');
    const focused = await tab.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.runtimeTile ?? '');
    expect(focused, 'the first Tab lands on a card').not.toBe('');
    const first = await tab.evaluate(() =>
      document.querySelector('[data-runtime-tile][aria-checked="true"]')?.getAttribute('data-runtime-tile'),
    );
    await tab.keyboard.press('ArrowRight');
    const next = await tab.evaluate(() => ({
      checked: document.querySelector('[data-runtime-tile][aria-checked="true"]')?.getAttribute('data-runtime-tile'),
      focused: (document.activeElement as HTMLElement | null)?.dataset.runtimeTile,
      outline: getComputedStyle(document.activeElement as Element).outlineStyle,
    }));
    expect(next.checked).not.toBe(first);
    expect(next.focused).toBe(next.checked ?? undefined);
    expect(next.outline, 'the focus ring is drawn').not.toBe('none');
    if (pictures !== undefined)
      await tab.screenshot({ path: join(pictures, 'cards-keyboard-768-light.png'), fullPage: true });
  } finally {
    await context.close();
  }
});
