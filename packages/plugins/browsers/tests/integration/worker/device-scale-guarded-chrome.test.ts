import { describe, expect, it } from 'bun:test';
import { SHARP_RECONCILE_MS } from '../../../daemon/worker/sharp-settle.ts';
import type { BrowserScreencastFrame } from '../../../contract/wire/browser.ts';
import {
  AFTER_TYPING_MS,
  boxAt,
  client,
  decoder,
  ends,
  inspect,
  pageId,
  PHONE,
  place,
  quiet,
  raw,
  scaleOf,
  scaleScreen,
  sharp,
  showingGreen,
  watched,
  wire,
  withAnotherWorker,
} from '../../support/browser/scale-screen.ts';

/**
 * A PHONE WATCHING A PAGE THAT HOLDS OR HELD A PASSWORD FIELD, AGAINST A REAL CHROME AND THE REAL WORKER: every picture of it is drawn masked, also when
 * a scroll, or the pointer alone, brings the field (all kinds of bringing it, by wheel and by finger:
 * tests/realworld/worker/scroll-brings-a-field.realworld.test.ts). WHEN a picture is taken is proven on a fake clock: tests/unit/worker/sharp-settle.test.ts.
 *
 * The browser context is marked sensitive for good by the first of these pages, and every page in it is drawn from the guard's own screenshots (the slow,
 * safe path): ordinary pages are watched in a browser of their own, device-scale-chrome.test.ts.
 */

describe('a screen that watches a guarded page sharply', () => {
  scaleScreen();

  it('guards a page from the moment a password field was in it: one a scroll or the pointer brings, and one nested in a block that is gone again', async () => {
    for (const [path, type] of [
      ['/scroll-brings', 'mouseWheel'],
      ['/pointer-brings', 'mouseMoved'],
    ] as const) {
      await withAnotherWorker(async () => {
        await watched(path, PHONE, async seen => {
          await seen.base.next(() => true, 'the first picture', 0);
          const before = seen.arrivals.length;
          for (let n = 0; n < 18; n += 1) {
            // A page that scrolls keeps moving on the screen: nothing secret is on it so far
            if (n === 14 && type === 'mouseWheel') expect(seen.arrivals.length - before).toBeGreaterThan(1);
            const at = { x: type === 'mouseMoved' ? 40 + n : 40, y: 300 };
            await client.dispatchInput(pageId, { kind: 'mouse', type, ...at, buttons: 0, deltaX: 0, deltaY: 12 });
          }
          const covered = async (last: BrowserScreencastFrame) =>
            (await inspect(last.dataBase64, 'image/jpeg', { x: 150, from: 45, to: 75 })).ink > 27;
          await ends(seen, 'the covered field', covered, 100);
          expect(await showingGreen(seen.base.all())).toBe(0);
        });
      });
    }
    await watched('/moving', { ...PHONE, scale: 2 }, async seen => {
      await seen.base.next(each => scaleOf(each) === 1, 'a native picture: this page is not guarded yet', 0);
      await seen.base.next(each => scaleOf(each) === 2, 'its first sharp picture', 0);
      await raw.evaluate(() => {
        const block = document.createElement('div');
        block.innerHTML = '<form><input type="password"></form>';
        document.body.append(block);
        block.remove();
      });
      // A picture sent before that may still be on its way here
      await Bun.sleep(200);
      const from = seen.arrivals.length;
      await place(60);
      // How long the page then stays quiet is the next test's; here only what kind of pictures bring the change
      await ends(seen, 'the box where it was put', sharp(boxAt(60)), 100);
      // A native picture is always a 1x frame: none was sent any more
      expect(seen.arrivals.slice(from).filter(each => each.scale === 1)).toEqual([]);
    });
  }, 60_000);

  // A slow machine composites a screenshot's redraw LATE: its render time falls after the shot (and its guard) ended. The other latenesses,
  // the ordinary page and the 1x viewer are proven on a fake clock (tests/unit/worker/sharp-settle.test.ts).
  it('a guarded page goes quiet although its screenshots are redrawn 150 ms late, and a change back within one shot still ends on the right picture', async () => {
    await watched('/guarded-moving', { ...PHONE, scale: 2 }, async seen => {
      const late = 150;
      wire.state.lateRenderMs = late;
      await seen.base.next(each => scaleOf(each) === 2, 'first guarded picture', 0);
      // Not one shot or frame for longer than the last look a guarded page may owe (SHARP_RECONCILE_MS after its last change) and its late
      // redraw: nothing is due any more. A page that goes on fails here.
      await quiet(seen, SHARP_RECONCILE_MS + 500 + late * 2, 12_000);
      wire.state.lateRenderMs = undefined;

      // A -> B -> A: the next REAL capture sees B; while its reply is held, the page returns to A.
      const nextShot = wire.state.shots + 1;
      wire.state.onShot = async (stage, index) => {
        if (index === nextShot) await place(stage === 'before' ? 220 : 60);
      };
      await place(60);
      // Every picture before the right one shows the box elsewhere (at 20, then at 220), so no long quiet is needed to tell it
      await ends(seen, 'the box back where it was (A)', sharp(boxAt(60, 220)), 100);
    });
  }, 60_000);

  it('a filled password field is painted over in EVERY sent frame while it is typed in, at every scale, with truthful decoded sizes through rapid resizes', async () => {
    let frames: readonly BrowserScreencastFrame[] = [];
    await watched('/secret', PHONE, async seen => {
      await raw.locator('#secret').focus();
      // What a person types is taken once they were shown the page.
      await seen.base.next(() => true, 'the first masked picture', 0);
      // This used to race a pre-resize guarded shot against the new scale label.
      for (const scale of [2, 1, 3, 2, 1, 2]) {
        await client.resize(pageId, { ...PHONE, scale });
        for (const text of ['a', 'b', 'c']) await client.dispatchInput(pageId, { kind: 'insertText', text });
      }
      // Then the scales it rushed through, each on its own, so that every one is certain to be among the judged pictures
      for (const scale of [3, 1]) {
        const mark = seen.base.mark();
        await client.resize(pageId, { ...PHONE, scale });
        await seen.base.next(each => scaleOf(each) === scale, `frame at ${String(scale)}x`, mark);
      }
      await Bun.sleep(AFTER_TYPING_MS);
      frames = seen.base.all();
    });
    expect(new Set(frames.map(scaleOf))).toEqual(new Set([1, 2, 3]));
    for (const frame of frames) {
      const scale = scaleOf(frame);
      const picture = await inspect(frame.dataBase64, 'image/jpeg', {
        x: 150 * scale,
        from: 50 * scale,
        to: 70 * scale,
      });
      expect([picture.width, picture.height]).toEqual([PHONE.width * scale, PHONE.height * scale]);
      // The dots a password shows could never fill a column: a black box over the field does. Beside the field nothing is painted.
      expect(picture.ink / (20 * scale)).toBeGreaterThan(0.9);
      const beside = { x: 350 * scale, from: 50 * scale, to: 70 * scale };
      expect((await inspect(frame.dataBase64, 'image/jpeg', beside)).ink / (20 * scale)).toBeLessThan(0.1);
    }
  }, 60_000);

  it('typing that moves or reveals a password field advances and masks EVERY frame, at 2x and at 1x', async () => {
    await watched('/moving-secret', { ...PHONE, scale: 2 }, async seen => {
      await raw.locator('#secret').focus();
      await seen.base.next(each => scaleOf(each) === 2, 'the first masked picture', 0);
      const frames = seen.base.all();
      const before = frames.length;
      for (let n = 0; n < 12; n++) {
        if (n === 6) {
          const mark = seen.base.mark();
          await client.resize(pageId, PHONE);
          await seen.base.next(each => scaleOf(each) === 1, 'the first masked picture at 1x', mark);
        }
        await client.dispatchInput(pageId, { kind: 'insertText', text: 'x' });
        await Bun.sleep(20);
      }
      // Must advance DURING typing, not only when the final input releases the pipeline.
      expect(frames.length - before).toBeGreaterThan(2);
      await Bun.sleep(AFTER_TYPING_MS);
      // One picture came with the resize: a second one at 1x is of the typing
      expect(frames.filter(each => scaleOf(each) === 1).length).toBeGreaterThan(1);
      for (const frame of frames) {
        const density = scaleOf(frame);
        const positions = await decoder.evaluate(
          async ({ data, density }) => {
            const image = new Image();
            image.src = `data:image/jpeg;base64,${data}`;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('no decoder');
            ctx.drawImage(image, 0, 0);
            return [40, 180, 320].filter(y => {
              const [r = 0, g = 255, b = 255] = ctx.getImageData(15 * density, (y + 15) * density, 1, 1).data;
              return r > 200 && g < 50 && b < 50;
            });
          },
          { data: frame.dataBase64, density },
        );
        expect(positions.length).toBeGreaterThan(0);
        for (const top of positions) {
          const picture = await inspect(frame.dataBase64, 'image/jpeg', {
            x: 150 * density,
            from: (top + 10) * density,
            to: (top + 30) * density,
          });
          expect([picture.width, picture.height]).toEqual([PHONE.width * density, PHONE.height * density]);
          expect(picture.ink / (20 * density)).toBeGreaterThan(0.9);
        }
      }
    });
  }, 60_000);
});
