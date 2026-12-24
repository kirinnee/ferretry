/** The parts of the new item in real Chrome at 390 and 1280, light and dark: every control a finger can hit, nothing wider than the screen. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/item-parts-scene.tsx', from: import.meta.dir, shots: 'ITEM_PARTS' });
const CELLS = [
  { width: 390, height: 844, scheme: 'light' },
  { width: 390, height: 844, scheme: 'dark' },
  { width: 1280, height: 800, scheme: 'light' },
  { width: 1280, height: 800, scheme: 'dark' },
] as const;

const fits = async (page: import('playwright-core').Page): Promise<void> => {
  const low = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.fy-item button:not(.fy-ask-part__ask), .fy-item label, .fy-item textarea')]
      .filter(each => each.offsetParent !== null && each.getBoundingClientRect().height < 43.5)
      .map(each => `${each.tagName} ${each.textContent?.slice(0, 24)} ${each.getBoundingClientRect().height}`),
  );
  expect(low).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
};

describe('the parts of the new item (real Chrome)', () => {
  for (const cell of CELLS) {
    const name = `${cell.width}-${cell.scheme}`;
    it(`a to-do: ticks show at once and the count follows (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&scene=todo`);
        await page.waitForSelector('[data-item-steps]');
        await settled(page);
        await run.shot(page, `todo-${name}-start`, { fullPage: true });
        expect(await page.locator('[data-item-count]').textContent()).toBe('1 of 5 done');
        await page.locator('[data-step="prune"] label').click();
        await settled(page);
        expect(await page.locator('[data-item-count]').textContent()).toBe('2 of 5 done');
        await run.shot(page, `todo-${name}-ticked`, { fullPage: true });
        await fits(page);
        expect(run.errors).toEqual([]);
      }));

    it(`a long form: each answer under its question, nothing required (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&scene=long`);
        await page.waitForSelector('[data-item-sections]');
        await settled(page);
        await run.shot(page, `long-${name}-empty`, { fullPage: true });
        expect(await page.locator('[data-item-count]').textContent()).toBe('0 of 3 answered');
        await page.locator('[data-section="colour"] label', { hasText: 'Plum' }).click();
        await settled(page);
        expect(await page.locator('[data-item-count]').textContent()).toBe('1 of 3 answered');
        await run.shot(page, `long-${name}-picked`, { fullPage: true });
        await fits(page);
        expect(run.errors).toEqual([]);
      }));

    it(`a long text that had to leave stays readable under its question (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&scene=wrote`);
        await page.waitForSelector('[data-item-sections]');
        await settled(page);
        await page.locator('[data-section="note"] textarea').fill('The painter may start on the Monday after, and the gate can stay shut that week.');
        await settled(page);
        await page.evaluate(() => (window as unknown as { __rewrite: () => void }).__rewrite());
        await settled(page);
        expect(await page.locator('[data-item-wrote]').count()).toBe(1);
        await run.shot(page, `wrote-${name}`, { fullPage: true });
        await fits(page);
        expect(run.errors).toEqual([]);
      }));

    it(`tabs: own text, a page of the topic, and the work slot's one line (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&scene=tabs`);
        await page.waitForSelector('[role="tablist"]');
        await settled(page);
        await run.shot(page, `tabs-${name}-now`, { fullPage: true });
        await page.locator('[data-item-tab="plan"]').click();
        await settled(page);
        await run.shot(page, `tabs-${name}-own`, { fullPage: true });
        await page.locator('[data-item-tab="garden"]').click();
        await settled(page);
        expect(await page.locator('[data-topic-page="garden"]').count()).toBe(1);
        await run.shot(page, `tabs-${name}-topic`, { fullPage: true });
        await fits(page);
        expect(run.errors).toEqual([]);
      }));
  }
});
