/** A remote image in a pull request's description is never requested, and a script in it never runs (phone). */
import { afterAll, describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pr-page-scene.tsx', from: import.meta.dir });
/** A second origin that counts what is asked of it: the plant the page must never fetch. */
let pixelRequests = 0;
const pixels = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () => {
    pixelRequests += 1;
    return new Response('', { status: 204 });
  },
});
afterAll(() => pixels.stop(true));

describe('PR page (phone)', () => {
  it('never requests a remote image of the description, and a script in it never runs', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      // The scene helper blocks every outside request; lift that here, or this test could never fail.
      await page.context().unroute('**/*');
      const pixel = `${pixels.url.origin}/pixel.png`;
      await run.goto(`/?theme=studio-light&case=long&pixel=${encodeURIComponent(pixel)}`);
      await page.waitForSelector('[data-pull-header]');
      await settled(page);
      expect(pixelRequests, 'the planted image was never asked for').toBe(0);
      expect(await page.locator('[data-gh-text] img').count()).toBe(0);
      expect(await page.locator('[data-gh-image]').count()).toBeGreaterThan(0);
      expect(run.errors).toEqual([]);
    }));
});
