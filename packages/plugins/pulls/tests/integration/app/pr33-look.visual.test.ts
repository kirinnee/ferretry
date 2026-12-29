/** THROWAWAY (never merged): pictures of the refused repositories, 390, light and dark. */
import { describe, expect, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pr33-look-scene.tsx', from: import.meta.dir });
const out = process.env.PR33_SHOTS ?? '/tmp/pr33-shots';
describe('pr33 look', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const [part, kind] of [['list', 'all'], ['list', 'signedout'], ['list', 'beside'], ['list', 'before'], ['overview', 'all'], ['overview', 'beside']])
      it(`390 ${scheme} ${part} ${kind}`, () =>
        scene.open({ width: 390, scheme }, async (page, run) => {
          await mkdir(out, { recursive: true });
          await run.goto(`/?theme=studio-${scheme}&case=${kind}&part=${part}`);
          await page.waitForSelector('[data-scene-ready] p, [data-scene-ready] ul');
          await settled(page);
          const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          console.log(`LOOK ${scheme}-${part}-${kind} sideways=${sideways} refused=${await page.locator('[data-refused-repo]').count()}`);
          await page.screenshot({ path: `${out}/pr33-${scheme}-${part}-${kind}.png`, fullPage: true });
          expect(sideways).toBeLessThanOrEqual(0);
          expect(run.errors).toEqual([]);
        }));
});
