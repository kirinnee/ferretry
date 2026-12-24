import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/change-scene.tsx', from: import.meta.dir, shots: 'CHANGE' });
const cells = [
  { width: 390, height: 844, scheme: 'light' },
  { width: 390, height: 480, scheme: 'dark' },
  { width: 390, height: 480, scheme: 'light' },
  { width: 1280, height: 800, scheme: 'light' },
  { width: 1280, height: 800, scheme: 'dark' },
] as const;

describe('Change asks what should change (real browser)', () => {
  for (const cell of [
    { width: 390, height: 844, scheme: 'light' },
    { width: 390, height: 480, scheme: 'light' },
    { width: 390, height: 480, scheme: 'dark' },
    { width: 1280, height: 800, scheme: 'light' },
  ] as const)
    it(`the question after Approve is on the screen, above the box (${cell.width}x${cell.height}, ${cell.scheme})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}`);
        await page.waitForSelector('[data-answer="change"]');
        await page.click('[data-answer="change"]');
        await page.fill('[data-ask-change] textarea', 'make the lid round');
        await page.click('[data-answer="approve"]');
        await page.waitForSelector('[data-ask-change-held]');
        await settled(page);
        const m = await page.evaluate(() => {
          const r = (s: string) => {
            const b = document.querySelector(s)?.getBoundingClientRect();
            return b === undefined ? null : { top: b.top, bottom: b.bottom, height: b.height };
          };
          return { held: r('[data-ask-change-held]'), box: r('[data-ask-change] textarea'), approve: r('[data-answer="approve"]'), vh: window.innerHeight };
        });
        console.log(`HELD ${cell.width}x${cell.height} ${cell.scheme} ${JSON.stringify(m)}`);
        await run.shot(page, `held-${cell.width}x${cell.height}-${cell.scheme}`);
        expect(m.held, 'the question is drawn').not.toBeNull();
        expect(m.held?.top).toBeGreaterThanOrEqual(0);
        expect(m.held?.bottom, 'the question is on the screen').toBeLessThanOrEqual(m.vh);
        expect(m.held?.bottom, 'above the box').toBeLessThanOrEqual(m.box?.top ?? 0);
        expect(run.errors).toEqual([]);
      }));

  for (const cell of cells)
    it(`Send and Cancel are on the screen and 44 px high (${cell.width}x${cell.height}, ${cell.scheme})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}`);
        await page.waitForSelector('[data-answer="change"]');
        await page.click('[data-answer="change"]');
        await page.waitForSelector('[data-ask-change-send]');
        await settled(page);
        const m = await page.evaluate(() => {
          const r = (s: string) => {
            const b = document.querySelector(s)?.getBoundingClientRect();
            return b === undefined ? null : { top: b.top, bottom: b.bottom, height: b.height, left: b.left, right: b.right };
          };
          return {
            send: r('[data-ask-change-send]'),
            cancel: r('[data-ask-change-cancel]'),
            box: r('[data-ask-change] textarea'),
            vh: window.innerHeight,
            vw: window.innerWidth,
            sw: document.documentElement.scrollWidth,
            focused: document.activeElement?.tagName,
          };
        });
        console.log(`MEASURE ${cell.width}x${cell.height} ${cell.scheme} ${JSON.stringify(m)}`);
        await run.shot(page, `change-${cell.width}x${cell.height}-${cell.scheme}`);
        expect(m.send, 'Send is drawn').not.toBeNull();
        expect(m.send?.top).toBeGreaterThanOrEqual(0);
        expect(m.send?.bottom, 'Send is on the screen').toBeLessThanOrEqual(m.vh);
        expect(m.cancel?.bottom, 'Cancel is on the screen').toBeLessThanOrEqual(m.vh);
        expect(m.send?.height).toBeGreaterThanOrEqual(44);
        expect(m.cancel?.height).toBeGreaterThanOrEqual(44);
        expect(m.sw, 'nothing scrolls sideways').toBeLessThanOrEqual(m.vw);
        expect(m.focused).toBe('TEXTAREA');
        expect(run.errors).toEqual([]);
      }));
});
