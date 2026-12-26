import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const scene = visualScene({ entry: 'fixtures/zz-many-scene.tsx', from: import.meta.dir });
describe('100 rows', () => {
  it('times one render', () =>
    scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
      for (const dirs of ['0', '1', '0', '1', '0', '1', '0', '1', '0', '1']) {
        await run.goto(`/?theme=studio-light&width=240px&dirs=${dirs}`);
        await page.waitForSelector('[data-sbar-session]');
        await page.waitForFunction(() => (window as unknown as { __ms?: number }).__ms !== undefined);
        const read = await page.evaluate(() => ({
          ms: Math.round(((window as unknown as { __ms: number }).__ms) * 10) / 10,
          rows: document.querySelectorAll('[data-sbar-session]').length,
          dirs: document.querySelectorAll('[data-sbar-dir]').length,
          cut: document.querySelectorAll('[data-sbar-dir-cut]').length,
        }));
        process.stdout.write(`ZZ dirs=${dirs} ${JSON.stringify(read)}\n`);
      }
      await settled(page);
      expect(run.errors).toEqual([]);
    }));
});
