/**
 * A PHONE WATCHING THE HOSTED BROWSER SHARPLY, in a real browser. The real `RemoteBrowserPane` (`fixtures/browser-sharp-scene.tsx`,
 * a fake display handing it one frame of a fake page, no daemon) on a 390 px phone whose screen has 2 device pixels per CSS pixel,
 * light and dark, shown twice: the frame the daemon draws today (scale 1, 390x700 pixels, stretched by the phone: soft) and the one
 * it draws for a scale-2 screen (780x1400 pixels, set at the same CSS size: sharp). The proof is on pixels the phone really painted:
 * the picture holds `scale` times the pixels and is the same CSS size either way (a sharp frame is not shown twice as big), and the 1 CSS px hairline is a black line
 * at scale 2 and a grey one at scale 1.
 *
 * Set `FY_BROWSER_SHARP_SHOTS_DIR` to keep `<scale>x-<scheme>.jpg` and `<scale>x-<scheme>-zoom.png` (they are not committed).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, Page } from 'playwright-core';
import { type ServedScene, serveScene } from '../../support/app/scene-page.ts';

setDefaultTimeout(120_000);
const shotsDir = process.env.FY_BROWSER_SHARP_SHOTS_DIR ?? '';

let browser: Browser;
let decoder: Page;
let served: ServedScene;

beforeAll(async () => {
  served = await serveScene(import.meta.dir, 'fixtures/browser-sharp-scene.tsx', 'browser-sharp');
  browser = await sharedChromium();
  decoder = await (await browser.newContext()).newPage();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  await served?.stop();
});

/** The darkest grey in one column of the picture, between two rows (device pixels): how black the line there is. */
async function darkest(png: Buffer, column: number, from: number, to: number): Promise<number> {
  return await decoder.evaluate(
    async ({ base64, column, from, to }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no canvas');
      ctx.drawImage(image, 0, 0);
      let darkest = 255;
      for (let y = from; y < to; y += 1) {
        const [r = 255, g = 255, b = 255] = ctx.getImageData(column, y, 1, 1).data;
        darkest = Math.min(darkest, (r + g + b) / 3);
      }
      return darkest;
    },
    { base64: png.toString('base64'), column, from, to },
  );
}

for (const scheme of ['light', 'dark'] as const) {
  describe(`sharp frame on a 2x phone: ${scheme}`, () => {
    it('shows the same CSS size at both scales, and a black hairline only at scale 2', async () => {
      const lines: Record<number, number> = {};
      for (const scale of [1, 2]) {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          hasTouch: true,
          isMobile: true,
          colorScheme: scheme,
          reducedMotion: 'reduce',
        });
        try {
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === served.origin ? await route.continue() : await route.abort(),
          );
          const page = await context.newPage();
          await page.goto(`${served.origin}/?theme=studio-${scheme}&scale=${String(scale)}`);
          const image = page.getByRole('img', { name: 'Live remote browser frame' });
          await image.waitFor();
          await page.waitForFunction(() => {
            const each = document.querySelector('img[alt="Live remote browser frame"]') as HTMLImageElement | null;
            return each?.complete === true && each.naturalWidth > 0;
          });
          await page.evaluate(async () => await document.fonts.ready);
          const facts = await image.evaluate(async each => {
            const picture = each as HTMLImageElement;
            const box = picture.getBoundingClientRect();
            const decoded = await createImageBitmap(await (await fetch(picture.currentSrc)).blob());
            return {
              natural: picture.naturalWidth,
              pixels: decoded.width,
              shown: box.width,
              scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          // The picture holds `scale` times the pixels and is shown at the same CSS width: 2x is sharper, never bigger.
          expect(facts.shown).toBeCloseTo(390, 0);
          expect(facts.scrollX).toBeLessThanOrEqual(0);
          expect(facts.pixels).toBe(390 * scale);
          // An image described by its scale reports its size in CSS pixels, so it is laid out at 390 whichever it holds.
          expect(facts.natural).toBe(390);
          await page.evaluate(() => window.scrollTo(0, 0));
          if (shotsDir !== '') {
            const box = await image.boundingBox();
            // The whole screen at CSS size, and the heading and hairline at DEVICE pixels, which is where soft and sharp differ.
            await page.screenshot({
              path: join(shotsDir, `${String(scale)}x-${scheme}.jpg`),
              type: 'jpeg',
              quality: 70,
              scale: 'css',
            });
            if (box !== null)
              await page.screenshot({
                path: join(shotsDir, `${String(scale)}x-${scheme}-zoom.png`),
                clip: { x: box.x + 10, y: box.y + 30, width: 200, height: 90 },
              });
          }
          // Last: taking a picture of one element scrolls the page to it.
          const png = await image.screenshot();
          // The hairline is at CSS y=100 and 300 CSS px wide from x=20: look at device pixels around row 200, column 150 CSS.
          lines[scale] = await darkest(png, 300, 194, 208);
        } finally {
          await context.close();
        }
      }
      console.log(`hairline darkest grey (0 black, 255 white) at 1x: ${String(lines[1])}, at 2x: ${String(lines[2])}`);
      expect(lines[2]).toBeLessThan(60);
      expect(lines[1]).toBeGreaterThan(lines[2] ?? 0);
    });
  });
}

describe('the swap from the soft picture to the sharp one', () => {
  it('moves no box: the picture and the input layer keep their rectangles, and nothing is resized', async () => {
    // Arrange: a 2x phone showing the 1x frame a moving page sends
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      reducedMotion: 'reduce',
    });
    try {
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === served.origin ? await route.continue() : await route.abort(),
      );
      const page = await context.newPage();
      await page.goto(`${served.origin}/?theme=studio-light&scale=1`);
      const image = page.getByRole('img', { name: 'Live remote browser frame' });
      await image.waitFor();
      const loaded = async () =>
        await page.waitForFunction(() => {
          const each = document.querySelector('img[alt="Live remote browser frame"]') as HTMLImageElement | null;
          return each?.complete === true && each.naturalWidth > 0;
        });
      await loaded();
      const rects = async () =>
        await page.evaluate(() => {
          const picture = document.querySelector('img[alt="Live remote browser frame"]') as HTMLImageElement;
          const layer = picture.parentElement?.querySelector('canvas.fy-remote-browser-input') as HTMLElement | null;
          const box = (element: Element | null) => {
            const rect = element?.getBoundingClientRect();
            return rect === undefined ? null : [rect.x, rect.y, rect.width, rect.height];
          };
          return {
            picture: box(picture),
            layer: box(layer),
            parent: box(picture.parentElement),
            natural: picture.naturalWidth,
          };
        });
      // A slow machine lays the input layer out after the picture loaded: the boxes are read once the layer has a size and two reads agree.
      const settledRects = async () => {
        let last = JSON.stringify(await rects());
        for (let attempt = 0; attempt < 100; attempt += 1) {
          await page.waitForTimeout(100);
          const next = await rects();
          const text = JSON.stringify(next);
          if (text === last && (next.layer?.[2] ?? 0) > 0) return next;
          last = text;
        }
        throw new Error('the picture and its input layer never settled');
      };
      const before = await settledRects();
      // Count every size the picture is given from here on: a swap that moved or resized it would be seen.
      await page.evaluate(() => {
        const picture = document.querySelector('img[alt="Live remote browser frame"]') as HTMLImageElement;
        const seen: number[][] = [];
        (window as unknown as { __sizes: number[][] }).__sizes = seen;
        new ResizeObserver(entries => {
          for (const entry of entries) seen.push([entry.contentRect.width, entry.contentRect.height]);
        }).observe(picture);
      });
      await page.waitForTimeout(100);
      const settled = (await page.evaluate(() => (window as unknown as { __sizes: number[][] }).__sizes)).length;

      // Act: the page stops moving and the sharp picture arrives
      const was = await image.evaluate(each => (each as HTMLImageElement).currentSrc);
      await page.evaluate(async () => await (window as unknown as { __sendSharp: () => Promise<void> }).__sendSharp());
      await page.waitForFunction(was => {
        const each = document.querySelector('img[alt="Live remote browser frame"]') as HTMLImageElement | null;
        return each?.complete === true && each.currentSrc !== was && each.srcset !== '';
      }, was);
      await page.waitForTimeout(150);
      const after = await rects();
      const sizes = await page.evaluate(() => (window as unknown as { __sizes: number[][] }).__sizes);

      // Assert: the same boxes to the pixel, and no size reported after the swap began
      expect(after.picture).toEqual(before.picture);
      expect(after.layer).toEqual(before.layer);
      expect(after.parent).toEqual(before.parent);
      expect(after.natural).toBe(before.natural);
      console.log(`sizes seen: ${JSON.stringify(sizes)} settled=${String(settled)}`);
      expect(sizes.length).toBe(settled);
    } finally {
      await context.close();
    }
  });
});
