/**
 * A PHONE'S FERRET HEADER IS ONE SLIM LINE, WITH THE REST OF THE HEADER ON SCREEN (owner, 19 Dec: "title on ONE line, less height"). In a
 * real browser over the REAL app (`mobile-scene.tsx`: the real toolbar slot, its status and Resume, its Options button), at 390px,
 * light and dark:
 *
 *  - "Give Me One Short Fact" on the stopped ferret (status + Resume visible) and "Review Header Title Fit" on the idle one
 *    ("Your turn" visible) keep their whole text in the page (the tooltip and Info say it all) but draw ONE line that ends in an
 *    ellipsis when it does not fit;
 *  - the bar is one control height (36px at most), nothing in it overlaps the title, the bar has nothing to scroll sideways, the
 *    page does not scroll sideways, and Options is a ghost icon button that keeps its accessible name and a box over 24px.
 *
 * `FY_HEADER_TITLE_FIT_SHOTS_DIR=<dir>` keeps `<case>-<width>-<scheme>.png` (local evidence for the PR, never committed).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sceneServerCommand, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const shotsDir = process.env.FY_HEADER_TITLE_FIT_SHOTS_DIR ?? '';
const scene = new URL('../../../../../app/tests/integration/fixtures/mobile-scene.tsx', import.meta.url).pathname;

type Browser = Awaited<ReturnType<typeof sharedChromium>>;

let browser: Browser;
let server: ReturnType<typeof Bun.spawn> | undefined;
let origin = '';

beforeAll(async () => {
  browser = await sharedChromium();
  server = Bun.spawn(sceneServerCommand(scene), { stderr: 'inherit', stdout: 'pipe' });
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  const first = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the scene server did not start')), 120_000)),
  ]);
  origin = (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 300_000);

afterAll(() => {
  server?.kill();
});

const CASES = [
  { name: 'stopped (Resume)', ferret: 'piper', title: 'Give Me One Short Fact', ready: '[data-ferret-start]' },
  { name: 'your turn', ferret: 'kai', title: 'Review Header Title Fit', ready: '.fy-ferret-status__word' },
] as const;

/** Opens the real chat page at `width` wearing `title` and reads the header's geometry. */
async function measure(c: (typeof CASES)[number], width: number, scheme: 'light' | 'dark') {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    colorScheme: scheme,
  });
  try {
    const tab = await context.newPage();
    const query = `theme=studio-${scheme}&title=${encodeURIComponent(c.title)}`;
    await tab.goto(`${origin}/d/ws/ferrets/${c.ferret}/chat?${query}`, { timeout: 120_000 });
    await tab.waitForSelector(c.ready, { timeout: 60_000 });
    await tab.waitForSelector('[data-modes-trigger]', { timeout: 60_000 });
    await tab.waitForTimeout(500);
    if (shotsDir !== '') {
      await tab.screenshot({
        clip: { x: 0, y: 0, width, height: 140 },
        path: join(shotsDir, `${c.ferret}-${width}-${scheme}.png`),
      });
    }
    return await tab.evaluate(() => {
      const title = document.querySelector('.fy-ferret-name__title') as HTMLElement;
      const bar = document.querySelector('.fy-slot[data-slot="ferret.toolbar"]') as HTMLElement;
      const options = document.querySelector('[data-modes-trigger]') as HTMLElement;
      const box = (el: Element) => el.getBoundingClientRect();
      const name = box(title);
      const others = Array.from(
        bar.querySelectorAll('.fy-ferret-status, [data-ferret-start], [data-modes-trigger]'),
      ).map(el => box(el));
      const lineHeight = Number.parseFloat(getComputedStyle(title).lineHeight);
      return {
        text: title.innerText,
        lines: Math.round(name.height / lineHeight),
        clippedX: title.scrollWidth > title.clientWidth + 1,
        clippedY: title.scrollHeight > title.clientHeight + 1,
        barHeight: box(bar).height,
        barOverflow: bar.scrollWidth - bar.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        overlap: others.some(
          o => o.left < name.right - 0.5 && o.right > name.left + 0.5 && o.top < name.bottom && o.bottom > name.top,
        ),
        optionsName: (options.getAttribute('aria-label') ?? options.textContent ?? '').trim(),
        optionsWidth: box(options).width,
        optionsHeight: box(options).height,
      };
    });
  } finally {
    await context.close();
  }
}

describe('the real ferret header at 390px is one slim line', () => {
  for (const c of CASES)
    for (const scheme of ['light', 'dark'] as const)
      it(`${c.name}, ${scheme}`, async () => {
        const m = await measure(c, 390, scheme);
        expect(m.text).toBe(c.title);
        expect(m.clippedY, 'the title is cut off below (a second line)').toBe(false);
        expect(m.lines, 'ONE line').toBe(1);
        expect(m.barHeight, 'the bar is one slim row').toBeLessThanOrEqual(36);
        expect(m.barOverflow, 'the bar scrolls sideways').toBeLessThanOrEqual(0);
        expect(m.pageOverflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
        expect(m.overlap, 'a control overlaps the title').toBe(false);
        expect(m.optionsName, 'Options keeps its name').toContain('Options');
        expect(m.optionsWidth, 'Options hit area').toBeGreaterThanOrEqual(24);
        expect(m.optionsHeight, 'Options hit area').toBeGreaterThanOrEqual(24);
      });
});

describe('the real ferret header holds together across the phone widths', () => {
  for (const c of CASES)
    for (const width of [320, 360, 430, 600, 767])
      it(`${c.name} at ${width}px`, async () => {
        const m = await measure(c, width, 'light');
        expect(m.barHeight, 'the bar is one slim row').toBeLessThanOrEqual(36);
        expect(m.barOverflow, 'the bar scrolls sideways').toBeLessThanOrEqual(0);
        expect(m.pageOverflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
        expect(m.overlap, 'a control overlaps the title').toBe(false);
        expect(m.optionsWidth, 'Options hit area').toBeGreaterThanOrEqual(24);
      });
});
