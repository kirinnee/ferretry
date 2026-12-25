import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/limit-page-scene.tsx', from: import.meta.dir, shots: 'LIMITPAGE' });
const CASES = [
  { name: 'reader-la-counted-utc', query: 'device=America/Los_Angeles&counted=UTC' },
  { name: 'reader-utc-counted-utc', query: 'device=UTC&counted=UTC' },
  { name: 'reader-kolkata-counted-utc', query: 'device=Asia/Kolkata&counted=UTC' },
];
describe('Limits page words', () => {
  for (const width of [390, 1280])
    for (const one of CASES)
      it(`draws ${one.name} at ${String(width)}`, () =>
        scene.open(
          { width, scheme: 'light' },
          async (page, run) => {
            await run.goto(`/?theme=studio-light&${one.query}`);
            await page.waitForSelector('[data-budget-zone]');
            await settled(page);
            const words = await page.locator('[data-budget-zone]').first().innerText();
            console.log(`WORDS ${one.name} ${String(width)}: ${words}`);
            expect(words).toMatch(/^The day ends at /u);
            expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
            await run.shot(page, `${one.name}-${String(width)}`, {} as never);
            expect(run.errors).toEqual([]);
          },
          { context: { deviceScaleFactor: width >= 1_000 ? 1 : 2 } },
        ));
});
