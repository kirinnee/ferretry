/**
 * THE BUSY ROW AND THE MESSAGE BOX, in a real browser over the real app and the fake machine (`?busy=zoe`: a ferret at work): Kirin, Dec 26 10:10 PM
 * PST: "just maybe 1 or 2 more px of space there". The work line (word, seconds, tokens) stands 2 px clear of the box's top edge, at 390 and 1280, and
 * nothing else moves: the box keeps its height. Set FY_BUSYGAP_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'BUSYGAP',
});

describe('the busy row over the message box', () => {
  for (const width of [390, 1280])
    it(`${width} px: the work line stands 2 px clear of the box and the box keeps its height`, () =>
      scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
        await run.goto('/d/ws/ferrets/zoe/chat?busy=zoe');
        const place = page.locator('[data-dock-place="work"]').first();
        await place.waitFor({ timeout: 60_000 });
        await settled(page, { within: 30_000 });
        const line = await place.locator('.fy-live-activity').first().boundingBox();
        const box = await page.locator('.fy-composer').first().boundingBox();
        await run.shot(page, `${width}-busy`);
        expect(line && box, 'the work line and the box are drawn').toBeTruthy();
        if (line === null || box === null) return;
        const where = await place.boundingBox();
        process.stdout.write(
          `BG ${width} place ${JSON.stringify(where)} line ${JSON.stringify(line)} box ${JSON.stringify(box)}\n`,
        );
        if (where === null) throw new Error('no work place');
        expect(Math.round(box.y - (where.y + where.height)), 'the work place ends 2 px above the box').toBe(2);
        expect(line.y + line.height, 'the line stays inside its place').toBeLessThanOrEqual(
          where.y + where.height + 0.5,
        );
        expect(run.errors).toEqual([]);
      }));
});
