/** THROWAWAY (never merged): pictures of the Plugins page, 390 and 1280, light and dark, three states. */
import { describe, expect, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/plugins-look-scene.tsx', from: import.meta.dir });
const out = process.env.PL_SHOTS ?? '/tmp/pl-shots';
describe('plugins look', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      for (const view of ['ok', 'waiting', 'notice'])
        it(`${width} ${scheme} ${view}`, () =>
          scene.open({ width, scheme }, async (page, run) => {
            await mkdir(out, { recursive: true });
            await run.goto(`/?theme=studio-${scheme}&view=${view}`);
            await page.waitForSelector('[data-scene-ready] [data-plugin]');
            await settled(page);
            expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
            const signs = await page.evaluate(() => document.querySelectorAll('[data-plugin] [data-plugin-sign]').length);
            const iconSigns = await page.evaluate(() => document.querySelectorAll('[data-plugin] [data-plugin-sign="icon"]').length);
            console.log(`LOOK ${width}-${scheme}-${view} signs=${signs} icons=${iconSigns}`);
            await page.screenshot({ path: `${out}/plugins-${width}-${scheme}-${view}.png`, fullPage: true });
            expect(run.errors).toEqual([]);
          }));
});
