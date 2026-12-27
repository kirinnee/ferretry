/** Throwaway pictures of the machine voice page (over the real voice scene, fake machine). */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/voice-step-scene.tsx', from: import.meta.dir, shots: 'NEXTPAGES' });
const CELLS = [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
];
for (const cell of CELLS)
  describe(`voice ${cell.width}`, () => {
    it('voice', () =>
      scene.open({ width: cell.width, mode: 'light' as const }, async (page, run) => {
        await page.setViewportSize(cell);
        await run.goto('/?view=machine&machine=1&theme=watercolour-light');
        await page.waitForSelector('[data-voice-machine-step]');
        await settled(page);
        await run.shot(page, `${cell.width}-voice`, { fullPage: true });
        console.log('SCROLL', cell.width, 'voice', await page.evaluate(() => document.documentElement.scrollHeight - innerHeight));
        expect(true).toBe(true);
      }));
  });
