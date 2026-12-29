/** THROWAWAY (never merged): pictures of the registry's find list with a plugin's sign. */
import { describe, expect, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/find-scene.tsx', from: import.meta.dir });
const out = process.env.FS_SHOTS ?? '/tmp/fs-shots';
describe('find sign look', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      it(`${width} ${scheme}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await mkdir(out, { recursive: true });
          await run.goto(`/?style=studio&mode=${scheme}&case=review`);
          await page.waitForSelector('[data-find-download]', { timeout: 20_000 });
          await settled(page);
          const signs = await page.evaluate(() => document.querySelectorAll('[data-find-row] [data-plugin-sign]').length);
          const rows = await page.evaluate(() => document.querySelectorAll('[data-find-row]').length);
          console.log(`FINDLOOK ${width}-${scheme} rows=${rows} signs=${signs}`);
          expect(signs).toBeGreaterThan(0);
          expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
          await page.screenshot({ path: `${out}/find-${width}-${scheme}.png`, fullPage: true });
          expect(run.errors).toEqual([]);
        }));
});
