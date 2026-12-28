import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/val-stop-scene.tsx', from: import.meta.dir, shots: 'VAL' });
const T = process.env.VAL_TAG ?? 'after';
for (const width of [390, 1280]) for (const mode of ['light', 'dark'] as const)
  it(`stop ${width} ${mode}`, async () => {
    await scene.open({ width, scheme: mode }, async (page, run) => {
      for (const [n, items] of [['1-items', 3], ['2-none', 0]] as const) {
        await run.goto(`/?mode=${mode}&items=${items}`);
        await page.waitForSelector('[data-ferret-action-item="stop"]');
        await page.click('[data-ferret-action-item="stop"]');
        await page.waitForTimeout(400);
        await settled(page);
        await run.shot(page, `${T}-${n}-${width}-${mode}`);
        console.log('BOX', width, mode, n, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"], [role="dialog"] button')].map(e => { const r = e.getBoundingClientRect(); return [e.tagName, e.textContent?.slice(0, 20), Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }))), 'focus', await page.evaluate(() => document.activeElement?.textContent?.slice(0, 20)));
        const both = await page.$('[data-stop-and-close]');
        if (both !== null) {
          await both.click();
          await page.waitForTimeout(400);
          await run.shot(page, `${T}-3-stopped-${width}-${mode}`);
          console.log('LEFT', await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length));
        }
      }
      expect(run.errors).toEqual([]);
    });
  }, 120000);
