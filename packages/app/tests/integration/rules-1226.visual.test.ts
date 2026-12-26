/** THROWAWAY (burrell, 2026-12-26): the ferret's rules panel, shut and open, Paint dark and light. Not part of any branch. */
import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const host = visualScene({ entry: scene, shots: 'RULES1226' });
beforeAll(async () => {
  await sharedChromium();
}, 400_000);
const OUT = process.env.FY_RULES1226_SHOTS_DIR ?? '/tmp';
const CELLS: Array<readonly [number, 'light' | 'dark']> = [[390, 'dark'], [1280, 'dark'], [390, 'light'], [1280, 'light']];
describe('rules panel', () => {
  for (const [width, mode] of CELLS)
    it.concurrent(`${width} paint ${mode}`, async () => {
      await host.open({ width, scheme: mode }, async (page, run) => {
        await run.goto(`/d/ws/ferrets/zoe/chat?style=paint&palette=watercolour&mode=${mode}`);
        await page.waitForSelector('[data-ferret-rules]', { timeout: 60_000 });
        await settled(page);
        const look = await page.evaluate(() => ({ ...document.documentElement.dataset }));
        if (look.style !== 'paint' || look.mode !== mode) throw new Error('the look is not Paint ' + mode + ': ' + JSON.stringify(look));
        const rect = await page.evaluate(() => {
          const b = document.querySelector('[data-ferret-rules]')?.getBoundingClientRect();
          return b === undefined ? null : { top: Math.round(b.top), h: Math.round(b.height), w: Math.round(b.width) };
        });
        appendFileSync(`${OUT}/rules.jsonl`, JSON.stringify({ width, mode, look, shut: rect }) + '\n');
        await run.shot(page, `rules-${width}-${mode}-1-shut`);
        await page.click('[data-rules-toggle]');
        await page.waitForSelector('[data-rule]');
        await settled(page);
        await run.shot(page, `rules-${width}-${mode}-2-open`);
      });
    });
});
