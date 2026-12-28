import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/val-item-scene.tsx', from: import.meta.dir, shots: 'VAL' });
const T = process.env.VAL_TAG ?? 'after';
for (const width of [390, 1280]) for (const mode of ['light', 'dark'] as const) for (const box of ['', 'box-'])
  it(`item ${box} ${width} ${mode}`, async () => {
    await scene.open({ width, scheme: mode }, async (page, run) => {
      await run.goto(`/?mode=${mode}${box === "" ? "" : "&box=1"}`);
      await page.waitForSelector('[data-ask-page] [data-answer]');
      await settled(page);
      await run.shot(page, `${T}-${box}1-item-${width}-${mode}`);
      console.log('HEAD', width, mode, JSON.stringify(await page.evaluate(() => {
        const b = (s: string) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r === undefined ? null : [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
        return { head: b('.fy-ask-head'), title: b('.fy-ask-page__title'), steps: b('.fy-ask-steps'), tools: b('.fy-ask-head__tools'), x: b('[data-ask-close]'), wide: document.documentElement.scrollWidth };
      })));
      await page.click('[data-ask-more]');
      await page.click('[role="menu"] >> text="Not needed"');
      await page.waitForTimeout(400);
      await settled(page);
      await run.shot(page, `${T}-${box}2-not-needed-${width}-${mode}`);
      const undo = await page.$('[data-page-line-press]');
      if (undo !== null) {
        await undo.click();
        await page.waitForTimeout(300);
        await run.shot(page, `${T}-${box}3-undone-${width}-${mode}`);
      }
      expect(run.errors).toEqual([]);
    });
  }, 120000);
