/** THROWAWAY: the trial pictures v2 of the one Pack page. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pack-one-scene.tsx', from: import.meta.dir, shots: 'PACKONE' });
const ready = async (page: import('playwright-core').Page) => {
  await page.waitForSelector('.po-band');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
};
describe('pack one trial v2', () => {
  for (const mode of ['light', 'dark'] as const)
    it(`sheet ${mode}`, () =>
      scene.open({ width: 3900, scheme: mode, height: 2400 }, async (page, run) => {
        await run.goto(`/?sheet=${mode}`);
        await ready(page);
        console.log('FONTS', mode, JSON.stringify(await page.evaluate(() => [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family))));
        await run.shot(page, `sheet-${mode}`, { fullPage: true });
        expect(run.errors).toEqual([]);
      }));
  for (const [state, view, width, mode] of [
    ['folded', 'graph', 1280, 'light'], ['open', 'graph', 1280, 'light'], ['open', 'list', 1280, 'light'], ['open', 'list', 390, 'light'],
    ['open', 'list', 390, 'dark'], ['open', 'graph', 1280, 'dark'], ['empty', 'graph', 1280, 'light'], ['empty', 'list', 390, 'light'],
  ] as const)
    it(`${state} ${view} ${width} ${mode}`, () =>
      scene.open({ width, scheme: mode }, async (page, run) => {
        await run.goto(`/?style=paint&palette=watercolour&mode=${mode}&state=${state}&view=${view}`);
        await ready(page);
        await run.shot(page, `${state}-${view}-${width}-${mode}`, { fullPage: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(run.errors).toEqual([]);
      }));
});
