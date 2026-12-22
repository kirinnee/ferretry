/**
 * EACH STYLE KEEPS ROOM FOR WHAT IT PAINTS BEYOND A BOX, in a real browser over fake data (`fixtures/outer-room-scene.tsx`: the real
 * ferret list in the real drawer slot, 40 rows): the owner's "+ New ferret" button with its hard shadow no longer has its corner cut off
 * by the box around it (22 Dec 2026: "each theme needs to describe its own space").
 *
 *   - NOTHING CUT: every painted control and panel's drawn extent (box + shadow + outline) is inside every ancestor that cuts it
 *     (`tests/support/browser/outer-room.ts`), in the styles that draw hard shadows (Neo, Anti-Posh, Gen Z, Pixel) and in Studio, with the
 *     keyboard ring on the button too.
 *   - NOTHING MOVED: in Studio the list's header, first row and button sit at the same x and y whether the room is declared or forced to 0,
 *     and the page does not scroll sideways, at 1280 and at 390.
 *
 * `FY_OUTER_ROOM_SHOTS_DIR=<dir>` keeps pictures there (`<width>-<style>-<scheme>-page.png`, and the button close up at 3x as
 * `...-button.png`) and widens the run to Paint and to dark; CI runs the small set.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { measureOuterRoom, ROOM_ZEROED_CSS, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const shotsDir = process.env.FY_OUTER_ROOM_SHOTS_DIR ?? '';
const scene = visualScene({ entry: 'fixtures/outer-room-scene.tsx', from: import.meta.dir });
const PROBES = { newFerret: '[data-ferret-new]', firstRow: '[data-sbar-session]', header: '.fy-sbar__filters' };
const STYLES =
  shotsDir === ''
    ? ['studio', 'neo', 'antiposh', 'genz', 'pixel']
    : ['studio', 'paint', 'neo', 'antiposh', 'genz', 'pixel'];
const SCHEMES = shotsDir === '' ? (['light'] as const) : (['light', 'dark'] as const);
const WIDTHS = [1_280, 390] as const;
const scenePath = (style: string, scheme: string, width: number): string =>
  `/?style=${style}&mode=${scheme}&rows=40&width=${width === 390 ? '390px' : '280px'}`;

describe('a style keeps the room for its shadows and focus ring inside the boxes that cut', () => {
  for (const width of WIDTHS) {
    for (const scheme of SCHEMES)
      for (const style of STYLES)
        it(`${style} ${scheme} at ${width}: the list and "+ New ferret" are not cut, and nothing sideways`, () =>
          scene.open(
            { width, scheme },
            async (page, run) => {
              await run.goto(scenePath(style, scheme, width));
              await page.waitForSelector('[data-ferret-new]');
              await settled(page);
              const read = await page.evaluate(measureOuterRoom, { root: '[data-drawer-box]', probes: PROBES });
              if (shotsDir !== '') {
                await mkdir(shotsDir, { recursive: true });
                await page.screenshot({ path: join(shotsDir, `${width}-${style}-${scheme}-page.png`) });
                const box = await page.locator('[data-ferret-new]').boundingBox();
                if (box !== null) {
                  const x = Math.max(0, box.x - 12);
                  const y = Math.max(0, box.y - 12);
                  await page.screenshot({
                    path: join(shotsDir, `${width}-${style}-${scheme}-button.png`),
                    clip: {
                      x,
                      y,
                      width: Math.min(width - x, box.width + 28),
                      height: Math.min((page.viewportSize()?.height ?? 800) - y, box.height + 28),
                    },
                  });
                }
              }
              expect(read.judged, 'a page that judged no painted box proved nothing').toBeGreaterThan(0);
              expect(read.probes.newFerret, 'the button is drawn').not.toBeNull();
              expect(read.misses, 'no shadow or ring is shaved by a box that cuts').toEqual([]);
              expect(read.sidewaysScroll, 'no sideways scrolling').toBe(false);
              // The ring too: focus the button and judge again.
              await page.focus('[data-ferret-new]');
              await page.keyboard.press('Shift+Tab');
              await page.keyboard.press('Tab');
              const ring = await page.evaluate(measureOuterRoom, { root: '[data-drawer-box]', probes: {} });
              expect(ring.misses, 'its focus ring is not shaved either').toEqual([]);
              expect(run.errors).toEqual([]);
            },
            shotsDir === '' ? undefined : { context: { deviceScaleFactor: 3 } },
          ));

    it(`Studio at ${width}: declaring the room moves nothing (same x and y as with every room at 0)`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto(scenePath('studio', 'light', width));
        await page.waitForSelector('[data-ferret-new]');
        await settled(page);
        const withRoom = await page.evaluate(measureOuterRoom, { root: '[data-drawer-box]', probes: PROBES });
        await page.addStyleTag({ content: ROOM_ZEROED_CSS });
        await settled(page);
        const without = await page.evaluate(measureOuterRoom, { root: '[data-drawer-box]', probes: PROBES });
        expect(withRoom.probes).toEqual(without.probes);
        expect(withRoom.sidewaysScroll).toBe(false);
      }));
  }
});
