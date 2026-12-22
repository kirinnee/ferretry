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
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

// The real app (Vite scene server); one page per ferret is loaded ONCE and then resized / re-themed live.
const scene = visualScene({
  entry: '../../../../../app/tests/integration/fixtures/mobile-scene.tsx',
  from: import.meta.dir,
  server: true,
  shots: 'HEADER_TITLE_FIT',
});

const CASES = [
  { name: 'stopped (Resume)', ferret: 'piper', title: 'Give Me One Short Fact', ready: '[data-ferret-start]' },
  { name: 'your turn', ferret: 'kai', title: 'Review Header Title Fit', ready: '.fy-ferret-status__word' },
] as const;

type Case = (typeof CASES)[number];
type Scheme = 'light' | 'dark';

/** The phone grid (width x scheme): the default run samples it, FY_VISUAL_GRID=full runs every cell. */
const PHONE = cells(
  (['light', 'dark'] as const).map(scheme => ({ name: `390-${scheme}`, width: 390, height: 844, phone: true, scheme })),
);

/** Reads the real header's geometry on the LIVE page, at its current width. */
async function measure(tab: Page) {
  return await tab.evaluate(() => {
    const title = document.querySelector('.fy-ferret-name__title') as HTMLElement;
    const bar = document.querySelector('.fy-slot[data-slot="ferret.toolbar"]') as HTMLElement;
    const options = document.querySelector('[data-modes-trigger]') as HTMLElement;
    const box = (el: Element) => el.getBoundingClientRect();
    const name = box(title);
    const others = Array.from(bar.querySelectorAll('.fy-ferret-status, [data-ferret-start], [data-modes-trigger]')).map(
      el => box(el),
    );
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
}

/** Puts the live page at `width` wearing `scheme` (the media query AND the app's own mode, as the picker does) and lets it settle. */
async function wear(tab: Page, width: number, scheme: Scheme) {
  await tab.setViewportSize({ width, height: 844 });
  await tab.emulateMedia({ colorScheme: scheme });
  await tab.evaluate(mode => {
    const themes = (window as unknown as { __fyThemes: { setMode: (mode: string) => void } }).__fyThemes;
    themes.setMode(mode);
  }, scheme);
  await tab.waitForFunction(mode => document.documentElement.getAttribute('data-mode') === mode, scheme);
  await settled(tab);
}

for (const c of CASES)
  describe(`the real ferret header: ${c.name}`, () => {
    // ONE page per ferret: its first paint is the one cost; every width and scheme below is a live switch.
    const live = scene.page(PHONE[0] as (typeof PHONE)[number]);
    const open = async (width: number, scheme: Scheme) => {
      const { page, run } = await live.get();
      if (page.url() === 'about:blank') {
        const query = `theme=studio-${scheme}&title=${encodeURIComponent(c.title)}`;
        await run.goto(`/d/ws/ferrets/${c.ferret}/chat?${query}`);
        await page.waitForSelector(c.ready, { timeout: 60_000 });
        await page.waitForSelector('[data-modes-trigger]', { timeout: 60_000 });
      }
      await wear(page, width, scheme);
      await run.shot(page, `${c.ferret}-${width}-${scheme}`);
      return page;
    };

    for (const cell of PHONE)
      it(`at 390px is one slim line, ${cell.scheme}`, async () => {
        const m = await measure(await open(cell.width, cell.scheme));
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

    for (const width of [320, 360, 430, 600, 767])
      it(`holds together at ${width}px`, async () => {
        const m = await measure(await open(width, 'light'));
        expect(m.barHeight, 'the bar is one slim row').toBeLessThanOrEqual(36);
        expect(m.barOverflow, 'the bar scrolls sideways').toBeLessThanOrEqual(0);
        expect(m.pageOverflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
        expect(m.overlap, 'a control overlaps the title').toBe(false);
        expect(m.optionsWidth, 'Options hit area').toBeGreaterThanOrEqual(24);
      });
  });
