/** THROWAWAY (never merged): pictures of the # topics and ~ loops menus, 390 and 1280, light and dark. */
import { describe, expect, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pr126-look-scene.tsx', from: import.meta.dir });
const out = process.env.PR126_SHOTS ?? '/tmp/pr126-shots';
describe('pr126 look', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      for (const [name, text] of [['ladder5', '@@@@@har'], ['ladder6', '@@@@@@har'], ['ladder7', '@@@@@@@har'], ['ladder1', '@har'], ['direct', '#har'], ['loops', '~night']] as const)
        it(`${width} ${scheme} ${name}`, () =>
          scene.open({ width, scheme }, async (page, run) => {
            await mkdir(out, { recursive: true });
            await run.goto(`/?theme=studio-${scheme}&compact=${width < 600 ? 1 : 0}`);
            const box = page.locator('.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]').first();
            await box.waitFor();
            await box.click();
            await page.keyboard.type(text);
            await page.waitForSelector('[role="option"], [data-ac-ladder]');
            await page.waitForTimeout(300);
            await settled(page);
            const cut = await page.evaluate(() => [...document.querySelectorAll('.fy-ac-name')].map(n => `${n.textContent}:${n.scrollWidth > n.clientWidth ? 'cut' : 'whole'}:${Math.round(n.getBoundingClientRect().width)}px`).join(' | '));
            console.log(`NAMES ${width}-${scheme}-${name} ${cut}`);
            const rows = await page.locator('[role="option"]').count();
            const nothing = await page.locator('[data-ac-ladder] button').count();
            const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            console.log(`LOOK ${width}-${scheme}-${name} rows=${rows} nothingMatches=${nothing} sideways=${sideways}`);
            await page.screenshot({ path: `${out}/pr126-${width}-${scheme}-${name}.png` });
            expect(sideways).toBeLessThanOrEqual(0);
            expect(run.errors).toEqual([]);
          }));
});
