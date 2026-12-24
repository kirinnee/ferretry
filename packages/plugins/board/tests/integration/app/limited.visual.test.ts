import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/limited-scene.tsx', from: import.meta.dir, shots: 'LIMITED' });
const CELLS = [
  { width: 390, scheme: 'light', view: 'item' },
  { width: 390, scheme: 'dark', view: 'item' },
  { width: 1280, scheme: 'light', view: 'item' },
  { width: 1280, scheme: 'dark', view: 'item' },
  { width: 390, scheme: 'light', view: 'plan' },
  { width: 390, scheme: 'dark', view: 'plan' },
] as const;

describe('a limited device', () => {
  for (const cell of CELLS)
    for (const limited of [0, 1]) {
      const name = `${cell.view}-${cell.width}-${cell.scheme}-${limited === 1 ? 'limited' : 'full'}`;
      it(`draws the line where the buttons stood (${name})`, () =>
        scene.open({ width: cell.width, scheme: cell.scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${cell.scheme}&view=${cell.view}&limited=${limited}`);
          if (cell.view === 'plan') {
            await page.click('[data-item-tab="spec"]');
            await page.waitForSelector('[data-item-work="spec"]');
          }
          await page.waitForTimeout(700);
          await settled(page);
          await run.shot(page, name);
          const facts = await page.evaluate(() => ({
            line: document.querySelectorAll('[data-ask-limited]').length,
            buttons: document.querySelectorAll('[data-answer], .fy-work-approve button').length,
            scrollW: document.documentElement.scrollWidth,
            view: window.innerWidth,
          }));
          expect(facts.line, JSON.stringify(facts)).toBe(limited === 1 ? 1 : 0);
          if (limited === 1) expect(facts.buttons, JSON.stringify(facts)).toBe(0);
          expect(facts.scrollW, 'no sideways scroll').toBeLessThanOrEqual(facts.view);
          expect(run.errors).toEqual([]);
        }));
    }
});
