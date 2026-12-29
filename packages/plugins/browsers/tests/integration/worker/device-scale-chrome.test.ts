import { describe, expect, it } from 'bun:test';
import type { BrowserScreencastFrame } from '../../../contract/wire/browser.ts';
import {
  boxAt,
  BUTTONS,
  click,
  client,
  ends,
  go,
  HAIRLINE,
  inspect,
  lookedAgain,
  pageId,
  PHONE,
  place,
  raw,
  scaleOf,
  scaleScreen,
  sharp,
  watched,
  wire,
} from '../../support/browser/scale-screen.ts';

/**
 * A PHONE WATCHING THE PAGE SHARPLY, AGAINST A REAL CHROME AND THE REAL WORKER.
 *
 * A screen with 2 or 3 device pixels per CSS pixel asks for a scale. The proof is of what only a Chrome can show, all measured on real pixels:
 *   - the frames come at that many pixels (a 1 px line is `scale` px thick) while their reported size stays in CSS pixels, and the page
 *     itself reports the ratio as `devicePixelRatio`;
 *   - a click at CSS coordinates lands on the same element at scale 1, 2 and 3;
 *   - an agent's screenshots are the same size whoever is watching (the whole viewport, and one element);
 *   - a viewport that would pass the pixel cap is drawn at a lower scale, never refused;
 *   - a real change is told from the redraw of the worker's own screenshot, the viewer is left on the last picture, sharp, and then nothing
 *     follows.
 * Pages that hold or held a password field have a file of their own, device-scale-guarded-chrome.test.ts.
 * WHEN a picture is taken is proven on a fake clock, for every timing: tests/unit/worker/sharp-settle.test.ts.
 *
 * Synthetic page; every listener is on an OS-chosen loopback port and no request leaves the machine.
 */

describe('a screen that watches the page sharply', () => {
  scaleScreen();

  it('draws a page two or three times as sharp, tells it its ratio, and lands a click and an agent screenshot as at 1x', async () => {
    await watched('/scale', PHONE, async seen => {
      const inks: number[] = [];
      for (const scale of [1, 2, 3]) {
        const mark = scale === 1 ? 0 : seen.base.mark();
        if (scale > 1) await client.resize(pageId, { ...PHONE, scale });
        const frame = await seen.base.next(
          each => scaleOf(each) === scale && each.width === PHONE.width,
          `frame at ${String(scale)}x`,
          mark,
        );
        // The frame says its size in CSS pixels whatever it holds, and says its scale only when it is above 1.
        expect(frame).toMatchObject({ width: PHONE.width, height: PHONE.height });
        expect(frame.scale).toBe(scale === 1 ? undefined : scale);
        const band = { x: Math.round(150 * scale), from: (HAIRLINE.top - 3) * scale, to: (HAIRLINE.top + 4) * scale };
        const picture = await inspect(frame.dataBase64, 'image/jpeg', band);
        expect([picture.width, picture.height]).toEqual([PHONE.width * scale, PHONE.height * scale]);
        // The ink of a black line on white is its thickness, whatever a JPEG does to its edges: `scale` device pixels.
        expect(picture.ink).toBeGreaterThan(scale * 0.6);
        expect(picture.ink).toBeLessThan(scale * 1.4);
        inks.push(picture.ink);
        expect(await raw.evaluate(() => window.devicePixelRatio)).toBe(scale);

        // An agent's screenshots, of the whole viewport and of one element, are the same size whoever is watching
        const dimensions = async (base64: string): Promise<[number, number]> => {
          const shot = await inspect(base64, 'image/png', { x: 0, from: 0, to: 0 });
          return [shot.width, shot.height];
        };
        const whole = await client.screenshot(pageId);
        const one = await client.screenshot(pageId, { target: { kind: 'selector', selector: '#b' } });
        expect(await dimensions(whole.screenshotBase64)).toEqual([PHONE.width, PHONE.height]);
        expect(await dimensions(one.screenshotBase64)).toEqual([120, 60]);

        // A click at CSS coordinates lands on the same element
        for (const [name, at] of [
          ['a', BUTTONS.a],
          ['b', BUTTONS.b],
        ] as const) {
          await raw.evaluate(() => {
            (window as unknown as { hit?: string }).hit = undefined;
          });
          await click(at);
          const landed = await raw.evaluate(() => (window as unknown as { hit?: string }).hit);
          expect(`${String(scale)}x on ${name}: ${String(landed)}`).toBe(`${String(scale)}x on ${name}: ${name}`);
        }
      }
      expect(inks[1]).toBeGreaterThan((inks[0] ?? 0) * 1.5);
      expect(inks[2]).toBeGreaterThan((inks[1] ?? 0) * 1.2);
    });
  }, 60_000);

  it('lowers a scale that would pass the pixel cap to one that fits, and never refuses it', async () => {
    await watched('/scale', PHONE, async seen => {
      const mark = seen.arrivals.length;
      await client.resize(pageId, { width: 1920, height: 1200, scale: 3 });
      // Chrome may still draw a frame of the old size while it resizes: the picture the viewer is left on is the one judged.
      const wide = async (last: BrowserScreencastFrame) => {
        const picture = await inspect(last.dataBase64, 'image/jpeg', { x: 0, from: 0, to: 0 });
        return last.width === 1920 && picture.width === 1920;
      };
      await ends(seen, 'a picture 1920 px wide', wide, 300);
      expect(seen.arrivals.slice(mark).every(each => each.scale === 1)).toBe(true);
      expect(await raw.evaluate(() => window.devicePixelRatio)).toBe(1);
    });
  }, 60_000);

  it('streams a moving page at 1x while it moves, answers an agent meanwhile, and ends on its last picture, sharp, once it stops', async () => {
    await watched('/moving', { ...PHONE, scale: 2 }, async seen => {
      await seen.base.next(each => scaleOf(each) === 2, 'the first sharp picture of a still page', 0);
      const from = seen.arrivals.length;
      await go(true);
      // A dozen soft frames, or a few seconds: how many a machine draws is no promise of ours.
      const soft = () => seen.arrivals.slice(from).filter(each => each.scale === 1).length;
      const until = performance.now() + 5_000;
      while (soft() < 12 && performance.now() < until) await Bun.sleep(20);
      expect(soft()).toBeGreaterThanOrEqual(2);
      // While it moves a sharp picture may only follow a stall as long as the settle time, never a frame just before it.
      const run = seen.arrivals.slice(from);
      const early = run.filter((each, at) => each.scale === 2 && each.at - (run[at - 1]?.at ?? -Infinity) < 120);
      expect(early).toEqual([]);
      await client.screenshot(pageId);

      await go(false);
      const stoppedFrom = seen.arrivals.length;
      const left = await raw.evaluate(() =>
        Number.parseInt(document.querySelector<HTMLElement>('#box')?.style.left ?? '', 10),
      );
      await ends(seen, 'a sharp picture of the last change', sharp(boxAt(left)));
      expect(seen.arrivals.slice(stoppedFrom).filter(each => each.scale === 2).length).toBeLessThanOrEqual(3);
    });
  }, 60_000);

  it('tells a real change from the redraw of its own screenshot: A -> B -> A -> B ends on B, sharp, and nothing follows', async () => {
    await watched('/moving', { ...PHONE, scale: 2 }, async seen => {
      // The box starts at 20: that is A
      await seen.base.next(each => scaleOf(each) === 2, 'sharp A', 0);
      await lookedAgain(seen);
      let mark = seen.base.mark();
      await place(220);
      await seen.base.next(each => scaleOf(each) === 1, 'real B before returning to A', mark);
      await Bun.sleep(60);
      await place(20);
      // The viewer must be ON A before the later B: a machine too slow to draw A in between would have nothing new to show.
      await ends(seen, 'A again, sharp', sharp(boxAt(20, 220)));
      mark = seen.base.mark();
      await place(220);
      await seen.base.next(each => scaleOf(each) === 1, 'the 1x frame of the later real B', mark);
      await ends(seen, 'the later real B, sharp (it must not be taken for an echo)', sharp(boxAt(220, 20)));

      // And a change DURING a real screenshot: it shows C, and the page is back at A before its reply arrives.
      const nextShot = wire.state.shots + 1;
      let during = 0;
      wire.state.onShot = async (stage, index) => {
        if (index !== nextShot) return;
        during += 1;
        await place(stage === 'before' ? 120 : 20);
      };
      await place(20);
      await ends(seen, 'A, sharp, after a screenshot that showed C', sharp(boxAt(20, 120, 220)), 100);
      expect(during).toBe(2);
    });
  }, 60_000);
});
