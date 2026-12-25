import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/kept-offer-scene.tsx', from: import.meta.dir });
const OUT = process.env.PICS ?? '/tmp/pics';
mkdirSync(OUT, { recursive: true });
for (const width of [390, 1280])
  for (const kept of [true, false])
    it(`${width} ${kept ? 'kept page' : 'stop page'}`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto(`/?theme=studio-light${kept ? '&kept=1' : ''}`);
        await page.waitForSelector('[data-pair-again-button]');
        await page.waitForTimeout(4000);
        await page.screenshot({ path: `${OUT}/${width}-${kept ? 'kept' : 'stop'}.png` });
        const button = page.locator('[data-pair-again-button]');
        expect(await button.count()).toBe(1);
        expect(await page.locator('[data-machine-stop]').count()).toBe(kept ? 0 : 1);
        expect(await page.locator('main[data-machine-offline]').count()).toBe(kept ? 1 : 0);
        const box = await button.boundingBox();
        expect(box !== null && box.x >= 0 && box.x + box.width <= width && box.height >= 44).toBe(true);
        await button.click();
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => window.location.pathname + window.location.search)).toBe('/pair?unreachable=ws');
      }));
