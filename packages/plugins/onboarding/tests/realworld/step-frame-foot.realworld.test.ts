/**
 * THE FOOT OF EVERY SETUP PAGE, in a real browser (the real `FlowPage` and frame over fake data, `fixtures/setup-flow-scene.tsx`), at
 * 390x844, 390x500 (the room a phone has with its keyboard open) and 1280x720, over a short page, a page with Skip, a page with a note,
 * and a long page that really scrolls (and one with fields at its end):
 *   - the main button stands at the SAME place on every short page, and on a phone at the lower edge of the window;
 *   - `data-stuck` is on only while something of the page is really hidden behind the foot, and the stuck foot is never a plain block
 *     (the painting goes on under it);
 *   - a focused field is never behind the foot;
 *   - the veil of a stuck foot is ONE colour from edge to edge: what it adds to the page is the same inside the column and just outside it.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: 'fixtures/setup-flow-scene.tsx',
  from: `${import.meta.dir}/../integration/app`,
  shots: 'FOOT',
});

const CELLS = [
  { width: 390, height: 844, mode: 'light' as const },
  { width: 390, height: 500, mode: 'light' as const },
  { width: 1280, height: 720, mode: 'light' as const },
];
// short page, a page with Skip, a page with a note: every one of them is short (it fits); the long page scrolls.
const SHORT = ['legacy', 'choice', 'unsaved'] as const;

interface Foot {
  readonly vh: number;
  readonly next: number | null;
  readonly footerBottom: number;
  readonly footerTop: number;
  readonly stuck: boolean;
  readonly fillAlpha: number;
  readonly borderImage: string;
}

const foot = (page: Page): Promise<Foot> =>
  page.evaluate(() => {
    const footer = document.querySelector('.fy-spf__footer') as HTMLElement;
    const next = document.querySelector('[data-step-next]');
    const box = footer.getBoundingClientRect();
    const fill = getComputedStyle(footer).backgroundColor;
    const alpha = /rgba?\(([^)]*)\)/
      .exec(fill)?.[1]
      ?.split(/[ ,/]+/)
      .filter(Boolean);
    const a = alpha === undefined ? 0 : alpha.length >= 4 ? Number(alpha[3]) : 1;
    return {
      vh: window.innerHeight,
      next: next === null ? null : Math.round(next.getBoundingClientRect().top),
      footerBottom: Math.round(box.bottom),
      footerTop: Math.round(box.top),
      stuck: footer.dataset.stuck === 'true',
      fillAlpha: fill === 'transparent' ? 0 : a,
      borderImage: getComputedStyle(footer).borderImageSource,
    };
  });

/** The colour of one pixel of the window (a 1 x 1 shot, read back through a canvas). */
const pixel = async (page: Page, x: number, y: number): Promise<readonly number[]> => {
  const shot = await page.screenshot({ clip: { x, y, width: 1, height: 1 }, type: 'png' });
  return await page.evaluate(async (data: string) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, shot.toString('base64'));
};

const open = async (page: Page, run: { goto: (path: string) => Promise<void> }, kase: string): Promise<void> => {
  await run.goto(`/?theme=watercolour-light&case=${kase}`);
  await page.waitForSelector('[data-step-page]');
  await settled(page);
  await page.waitForTimeout(200);
};

for (const cell of CELLS)
  describe(`the foot of a setup page ${cell.width}x${cell.height}`, () => {
    it('the main button stands in ONE place on every short page, and on a phone at the lower edge', () =>
      scene.open(cell, async (page, run) => {
        const seen: Record<string, Foot> = {};
        // A phone with its keyboard up (500 px) has room for the short page only: the others really scroll there (the next row).
        for (const kase of cell.height < 600 ? SHORT.slice(0, 1) : SHORT) {
          await open(page, run, kase);
          seen[kase] = await foot(page);
          expect(seen[kase]?.stuck, `${kase}: nothing is hidden behind the foot, so it is not stuck`).toBe(false);
        }
        const tops = Object.values(seen).map(item => item.next);
        expect(new Set(tops).size, `the main button's top on every short page: ${JSON.stringify(seen)}`).toBe(1);
        if (cell.width < 600)
          for (const [kase, item] of Object.entries(seen))
            expect(
              item.footerBottom,
              `${kase}: the foot stands on the lower edge of the window`,
            ).toBeGreaterThanOrEqual(item.vh - 1);
      }));

    it('a long page that really scrolls: stuck while the body reaches under the foot, not at its end, and never a plain block', () =>
      scene.open(cell, async (page, run) => {
        await open(page, run, 'tall');
        const top = await foot(page);
        if (cell.height !== 500) await run.shot(page, `${cell.width}-light-scroll`);
        expect(top.stuck, 'at the top of a long page the foot is stuck').toBe(true);
        // No word of the page shows behind a stuck foot: everything of the body is painted magenta, and no pixel inside the foot's box is.
        await page.addStyleTag({
          content: '.fy-spf__body, .fy-spf__body * { background: #ff00ff !important; color: #ff00ff !important }',
        });
        const box = await page.evaluate(() => {
          const rect = (document.querySelector('.fy-spf__footer') as HTMLElement).getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        });
        for (const [x, y] of [
          [box.left + 4, box.top + 4],
          [(box.left + box.right) / 2, box.top + 6],
          [box.right - 4, box.top + 4],
          [box.left + 4, box.bottom - 4],
          [box.right - 4, box.bottom - 4],
        ] as const) {
          const [r = 0, g = 0, b = 0] = await pixel(page, Math.round(x), Math.round(Math.min(y, top.vh - 1)));
          expect(
            r > 200 && g < 60 && b > 200,
            `no word of the body shows in the foot at ${Math.round(x)},${Math.round(y)} (${r},${g},${b})`,
          ).toBe(false);
        }
        // The foot's strip runs to the lower edge of the window.
        expect(top.footerBottom, 'the foot ends at the lower edge of the window').toBeGreaterThanOrEqual(top.vh - 1);
        expect(top.footerBottom, 'the foot is in view').toBeLessThanOrEqual(top.vh + 1);
        await page.locator('[data-scene-main]').evaluate(el => el.scrollTo(0, el.scrollHeight));
        await page.waitForTimeout(250);
        const end = await foot(page);
        expect(end.stuck, 'at the end of the page nothing is behind the foot').toBe(false);
        expect(end.footerBottom).toBeLessThanOrEqual(end.vh + 1);
      }));

    it('a focused field is never behind the foot', () =>
      scene.open(cell, async (page, run) => {
        await open(page, run, 'field');
        const field = page.locator('[data-last-field]');
        await field.focus();
        await page.waitForTimeout(300);
        const place = await page.evaluate(() => {
          const input = document.querySelector('[data-last-field]') as HTMLElement;
          const footer = document.querySelector('.fy-spf__footer') as HTMLElement;
          return { bottom: input.getBoundingClientRect().bottom, footerTop: footer.getBoundingClientRect().top };
        });
        expect(place.bottom, 'the focused field ends above the foot').toBeLessThanOrEqual(place.footerTop + 1);
      }));
  });

// The veil of a stuck foot, light and dark, on a phone and a wide window: over ONE flat ground (the painting, the cards and the grain are
// taken away, so what is under the foot is the same colour everywhere) the foot's colour is the same inside the column and just outside it.
for (const cell of [
  { width: 390, height: 844, mode: 'light' as const },
  { width: 390, height: 844, mode: 'dark' as const },
  { width: 1280, height: 720, mode: 'light' as const },
  { width: 1280, height: 720, mode: 'dark' as const },
])
  describe(`the stuck foot is one veil from edge to edge ${cell.width} ${cell.mode}`, () => {
    it('inside the column and just outside it the foot has the same colour', () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=watercolour-${cell.mode}&case=legacy`);
        await page.waitForSelector('[data-step-page]');
        await settled(page);
        await page.addStyleTag({
          content:
            'html,body,.fy-sf-root{background:#7a7a7a !important;background-image:none !important}' +
            '.fy-sf-root *:not(.fy-spf__footer){background-image:none !important}' +
            '.fy-sf-root > :not(.fy-spf){display:none !important}' +
            '.fy-spf{background:#7a7a7a !important}',
        });
        // A short page is not stuck by itself: the veil is looked at where the foot is made stuck by hand.
        const where = await page.evaluate(() => {
          const footer = document.querySelector('.fy-spf__footer') as HTMLElement;
          footer.dataset.stuck = 'true';
          const column = (document.querySelector('.fy-spf__page') as HTMLElement).getBoundingClientRect();
          return {
            y: Math.round(footer.getBoundingClientRect().top + 6),
            inside: Math.round(column.left + column.width / 2),
            outside: Math.max(1, Math.round(column.left / 2)),
          };
        });
        const inside = await pixel(page, where.inside, where.y);
        const outside = await pixel(page, where.outside, where.y);
        for (let index = 0; index < 3; index += 1)
          expect(
            Math.abs((inside[index] ?? 0) - (outside[index] ?? 0)),
            `channel ${index}: inside the column ${JSON.stringify(inside)}, just outside ${JSON.stringify(outside)}`,
          ).toBeLessThanOrEqual(2);
      }));
  });
