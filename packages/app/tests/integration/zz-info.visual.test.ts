import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(120_000);
const scene = visualScene({ entry: new URL('./fixtures/zz-info-scene.tsx', import.meta.url).pathname, shots: 'INFO' });
describe('info', () => {
  for (const [width, scheme] of [[320, 'dark'], [390, 'dark'], [390, 'light'], [1280, 'dark'], [1280, 'light']] as const)
    it(`${width} ${scheme}`, () => scene.open({ width, height: width > 600 ? 700 : 844, scheme }, async (page, run) => {
      await run.goto(`/?theme=watercolour-${scheme}&style=paint`);
      await page.waitForSelector('[data-info-scene]'); await settled(page);
      const read = await page.evaluate(() => [...document.querySelectorAll('[data-setting-row]')].map(row => {
        const r = (el: Element | null) => { const b = el?.getBoundingClientRect(); return b === undefined ? undefined : [b.left, b.top, b.right, b.bottom].map(Math.round); };
        const range = document.createRange(); const label = row.querySelector('[data-setting-label]') as Element; range.selectNodeContents(label);
        const words = [...range.getClientRects()].map(b => [b.left, b.top, b.right, b.bottom].map(Math.round));
        return { row: r(row), info: r(row.querySelector('[data-setting-info]')), group: r(row.querySelector('[role=radiogroup]')), words };
      }));
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      console.log(`INFO ${width} ${scheme} scroll ${wide}`);
      for (const one of read) { const i = one.info; const hit = i !== undefined && one.words.some(w => w[0]! < i[2]! && w[2]! > i[0]! && w[1]! < i[3]! && w[3]! > i[1]!); const onGroup = i !== undefined && one.group !== undefined && one.group[0]! < i[2]! && one.group[2]! > i[0]! && one.group[1]! < i[3]! && one.group[3]! > i[1]!; console.log(`INFO   high ${one.row![3]! - one.row![1]!} info ${JSON.stringify(i)} group ${JSON.stringify(one.group)} onWords ${hit} onControl ${onGroup}`); }
      await run.shot(page, `${process.env.WHICH}-${width}-${scheme}`, { fullPage: true });
      expect(run.errors).toEqual([]);
    }));
});
