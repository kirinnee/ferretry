/**
 * EACH STYLE KEEPS ROOM FOR WHAT IT PAINTS BEYOND A BOX, in a real browser over fake data (`fixtures/outer-room-scene.tsx`: the real
 * ferret list in the real drawer slot, 40 rows): the owner's "+ New ferret" button with its hard shadow no longer has its corner cut off
 * by the box around it (22 Dec 2026: "each theme needs to describe its own space").
 *
 *   - NOTHING CUT: every painted control and panel's drawn extent (box + shadow + outline) is inside every ancestor that cuts it
 *     (`tests/support/browser/outer-room.ts`), in the styles that draw hard shadows (Neo, Anti-Posh, Gen Z, Pixel) and in Studio.
 *   - NOTHING MOVED: in Studio the list's button and first row sit at the same x and y whether the room is declared or forced to 0, and
 *     the page does not scroll sideways, at 1280 and at 390.
 *
 * Set `FY_OUTER_ROOM_SHOTS_DIR` to keep `<viewport>-<style>-<mode>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { measureOuterRoom, ROOM_ZEROED_CSS, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const scene = visualScene({ entry: 'fixtures/outer-room-scene.tsx', from: import.meta.dir, shots: 'OUTER_ROOM' });
const PROBES = { newFerret: '[data-ferret-new]', firstRow: '[data-sbar-session]', list: '.fy-sbar__list' };
const STYLES = ['studio', 'neo', 'antiposh', 'genz', 'pixel'] as const;
const CELLS = [
  { width: 1_280, scheme: 'light' },
  { width: 390, scheme: 'light' },
] as const;

describe('a style keeps the room for its shadows and focus ring inside the boxes that cut', () => {
  for (const cell of CELLS) {
    for (const style of STYLES)
      it(`${style} at ${cell.width}: the list and "+ New ferret" are not cut, and nothing sideways`, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(
            `/?style=${style}&mode=${cell.scheme}&rows=40&width=${cell.width === 390 ? '390px' : '280px'}`,
          );
          await page.waitForSelector('[data-ferret-new]');
          await settled(page);
          const read = await page.evaluate(measureOuterRoom, { root: '[data-drawer-box]', probes: PROBES });
          await run.shot(page, `${cell.width}-${style}-${cell.scheme}`);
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
        }));

    it(`Studio at ${cell.width}: declaring the room moves nothing (same x and y as with every room at 0)`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?style=studio&mode=${cell.scheme}&rows=40&width=${cell.width === 390 ? '390px' : '280px'}`);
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
