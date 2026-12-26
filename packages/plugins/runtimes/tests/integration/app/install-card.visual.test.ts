/** Throwaway pictures of the install card. FY_INSTALLCARD_SHOTS_DIR keeps <width>-<scheme>-<case>.png. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/install-scene.tsx', from: import.meta.dir, shots: 'INSTALLCARD' });
const cellsOf = [
  { width: 390, scheme: 'light' as const },
  { width: 390, scheme: 'dark' as const },
  { width: 1280, scheme: 'light' as const },
  { width: 1280, scheme: 'dark' as const },
];
for (const cell of cellsOf)
  describe(`install card ${cell.width} ${cell.scheme}`, () => {
    const shotAs = (name: string, kase: string, act?: (page: import('playwright-core').Page) => Promise<void>) =>
      it(name, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=studio-${cell.scheme}&case=${kase}`);
          await page.waitForSelector('[data-install-panel], [data-install-reading]');
          await page.waitForSelector('[data-install-panel]');
          await settled(page);
          if (act !== undefined) await act(page);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow, `${kase}: no sideways scroll`).toBeLessThanOrEqual(0);
          await run.shot(page, `${cell.width}-${cell.scheme}-${kase}`, { fullPage: true });
          expect(run.errors).toEqual([]);
        }),
      );
    shotAs('list', 'list');
    shotAs('before', 'before');
    shotAs('unread', 'unread');
    shotAs('while', 'while', async page => {
      await page.click('[data-install-run]');
      await page.waitForSelector('[data-install-item]');
    });
    shotAs('failed', 'failed', async page => {
      await page.click('[data-install-run]');
      await page.waitForSelector('[data-install-failed]');
    });
    it('done', () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&case=done`);
        await page.waitForSelector('[data-install-run]');
        await page.click('[data-install-run]');
        await page.waitForSelector('[data-scene-signin]');
        await settled(page);
        await run.shot(page, `${cell.width}-${cell.scheme}-done`, { fullPage: true });
        expect(run.errors).toEqual([]);
      }));
  });
