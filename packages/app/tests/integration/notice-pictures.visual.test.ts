/** THROWAWAY: pictures of Agenda › Inbox › Updates with the new spend-limit notices, the row and the opened notice. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: 'fixtures/notice-scene.tsx', from: import.meta.dir, shots: 'NOTICE', context: { timezoneId: 'America/Los_Angeles', locale: 'en-US' } });
const CELLS = [390, 1280].flatMap(width => (['light', 'dark'] as const).map(scheme => ({ width, scheme })));

describe('the spend-limit notice in Agenda › Updates', () => {
  for (const cell of CELLS)
    it(`row and opened notice ${cell.width} ${cell.scheme}`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/d/ws/agenda?place=inbox&theme=studio-${cell.scheme}`);
        await page.getByRole('button', { name: /^Updates/u }).first().click({ timeout: 40_000 }).catch(async () => {
          await page.locator('text=/^Updates/').first().click({ timeout: 20_000 });
        });
        await settled(page);
        console.log(`PAGE ${cell.width}-${cell.scheme}: ${(await page.locator('main').first().innerText().catch(() => '(no main)')).replace(/\n/g, ' | ').slice(0, 600)}`);
        await run.shot(page, `debug-${cell.width}-${cell.scheme}`);
        await page.waitForSelector('.fy-ask-row__summary', { timeout: 30_000 });
        await settled(page);
        const rows = await page.locator('.fy-ask-row__summary').allInnerTexts();
        console.log(`ROWS ${cell.width}-${cell.scheme}: ${JSON.stringify(rows)}`);
        await run.shot(page, `updates-row-${cell.width}-${cell.scheme}`);
        await page.locator('.fy-ask-row__summary').first().click();
        await page.waitForSelector('[data-ask-why]', { timeout: 30_000 });
        await settled(page);
        const why = await page.locator('[data-ask-why]').innerText();
        console.log(`OPEN ${cell.width}-${cell.scheme}: ${why.replace(/\n/g, ' | ')}`);
        await run.shot(page, `updates-open-${cell.width}-${cell.scheme}`, { fullPage: true });
        expect(why).toContain('It resets');
      }));
});
