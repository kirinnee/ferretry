/** THROWAWAY (never committed to a PR): pictures of the Warden strip and the Waiting page, 390/1280, light/dark. FY_ZONE_SHOTS_DIR keeps them. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: 'fixtures/zone-scene.tsx', from: import.meta.dir, shots: 'ZONE', context: { timezoneId: 'America/Los_Angeles', locale: 'en-US' } });
const CELLS = [390, 1280].flatMap(width => (['light', 'dark'] as const).map(scheme => ({ width, scheme })));
const STRIPS = ['clear', 'flags', 'notice', 'paced'];

describe('the Warden strip', () => {
  for (const cell of CELLS)
    for (const strip of STRIPS)
      it(`strip ${strip} ${cell.width} ${cell.scheme}`, () =>
        scene.open(cell, async (page, run) => {
          const seen: string[] = [];
          for (const path of ['/d/ws']) {
            await run.goto(`${path}?theme=studio-${cell.scheme}&strip=${strip}`);
            const hit = await page.waitForSelector('text=Ferret checks', { timeout: 25_000 }).then(() => true, () => false);
            seen.push(`${path}:${hit}`);
            if (hit) break;
          }
          await settled(page);
          const text = await page.locator('text=Ferret checks').first().locator('xpath=..').innerText().catch(() => '(not found)');
          console.log(`STRIP ${strip} ${cell.width}-${cell.scheme} [${seen.join(' ')}]: ${text.replace(/\n/g, ' | ')}`);
          await run.shot(page, `strip-${strip}-${cell.width}-${cell.scheme}`);
          expect(seen.some(entry => entry.endsWith(':true'))).toBe(true);
        }));
});

describe('the Waiting page with the Agenda off', () => {
  for (const cell of CELLS)
    for (const asks of ['1', '0'])
      it(`waiting asks=${asks} ${cell.width} ${cell.scheme}`, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/d/ws/asks?theme=studio-${cell.scheme}&agenda=off&asks=${asks}`);
          await page.waitForSelector('[data-notices-need-agenda]', { timeout: 40_000 });
          await settled(page);
          const text = await page.locator('[data-waiting-on-you]').innerText();
          console.log(`WAITING asks=${asks} ${cell.width}-${cell.scheme}: ${text.replace(/\n/g, ' | ').slice(0, 300)}`);
          await run.shot(page, `waiting-${asks === '1' ? 'with-question' : 'empty'}-${cell.width}-${cell.scheme}`);
          const sizes = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
          expect(sizes[0]).toBeLessThanOrEqual(sizes[1] ?? 0);
        }));
  for (const cell of CELLS.slice(0, 1))
    it(`agenda on never says it ${cell.width}`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/d/ws/asks?theme=studio-light`);
        await page.waitForSelector('[data-waiting-on-you="agenda"]', { timeout: 40_000 });
        expect(await page.locator('[data-notices-need-agenda]').count()).toBe(0);
      }));
});
