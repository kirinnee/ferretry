import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/zz-direct-scene.tsx', from: import.meta.dir, shots: 'DIRECT' });
describe('direct only pictures', () => {
  for (const width of [390, 1280]) for (const scheme of ['light', 'dark'] as const)
    it(`${width} ${scheme}`, () => scene.open({ width, scheme }, async (page, run) => {
      await run.goto(`/?theme=studio-${scheme}`);
      await page.waitForSelector('[data-scene-ready]'); await settled(page);
      const read = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, text: document.body.innerText,
        clipped: [...document.querySelectorAll('label, button, p, span')].filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible').map(e => e.textContent) }));
      console.log('READ', width, scheme, JSON.stringify(read));
      await page.screenshot({ path: `${process.env.FY_DIRECT_SHOTS_DIR}/direct-${width}-${scheme}.png`, fullPage: true });
      expect(run.errors).toEqual([]);
    }));
});
