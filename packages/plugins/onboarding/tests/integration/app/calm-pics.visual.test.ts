/** Throwaway: pictures of the calm tools page. FY_CALM_SHOTS_DIR keeps <width>-<mode>-<case>.png and prints the page's heights. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/calm-scene.tsx', from: import.meta.dir, shots: 'CALM' });
const CASES = ['all-missing', 'two-here', 'password', 'failed', 'by-hand'];
const CELLS = [
  { width: 1280, height: 720, mode: 'light' as const },
  { width: 390, height: 844, mode: 'light' as const },
  { width: 390, height: 844, mode: 'dark' as const },
];
for (const cell of CELLS)
  describe(`calm ${cell.width} ${cell.mode}`, () => {
    for (const kase of [...CASES, 'settings-two', 'settings-all', 'settings-password']) {
      if (cell.mode === 'dark' && kase === 'settings-all') continue;
      it(kase, () =>
        scene.open(cell, async (page, run) => {
          await page.setViewportSize({ width: cell.width, height: cell.height });
          await run.goto(`/?theme=watercolour-${cell.mode}&case=${kase}`);
          await page.waitForSelector('[data-testid="tools-list"], [data-tools-all-here]');
          await page.waitForTimeout(900);
          if (kase === 'password') {
            await page.locator('[data-step-next]').click();
            await page.waitForFunction(() => document.body.innerText.includes('Goes to sudo once'), undefined, { timeout: 8000 });
          }
          if (kase === 'settings-password') {
            await page.locator('[data-tools-press]').click();
            await page.waitForFunction(() => document.body.innerText.includes('Goes to sudo once'), undefined, { timeout: 8000 });
          }
          if (kase === 'failed') {
            await page.locator('[data-step-next]').click();
            await page.waitForFunction(() => document.body.innerText.includes('Try again'), undefined, { timeout: 8000 });
          }
          await settled(page);
          const m = await page.evaluate(() => {
            const rows = document.querySelectorAll('[data-choice-item]');
            const tops = [...rows].slice(0, 6).map(r => Math.round(r.getBoundingClientRect().height));
            const footer = document.querySelector('[data-step-footer]')?.getBoundingClientRect();
            const inner = [...document.querySelectorAll('.fy-spf__main, .fy-spf__body, .fy-spf__page, main')].map(e => [e.className.toString().slice(0, 14), e.scrollHeight - e.clientHeight]);
            return { inner, scrollH: document.documentElement.scrollHeight, clientH: document.documentElement.clientHeight, rowH: tops, footerTop: footer === undefined ? null : Math.round(footer.top), footerBottom: footer === undefined ? null : Math.round(footer.bottom) };
          });
          console.log('MEASURE', cell.width, cell.mode, kase, JSON.stringify(m));
          await run.shot(page, `${cell.width}-${cell.mode}-${kase}`, { fullPage: cell.width === 390 });
        }),
      );
    }
  });
