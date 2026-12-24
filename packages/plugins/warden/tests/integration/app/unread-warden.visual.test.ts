/** Throwaway pictures of the Warden login-runs-out form at 390 and 1280, dark and light (FY_UNREADPICS_SHOTS_DIR). Also records what looks cut. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/unread-warden-scene.tsx', from: import.meta.dir, shots: 'UNREADPICS' });

describe('unread pictures: warden', () => {
  for (const width of [390, 1280] as const)
    for (const scheme of ['dark', 'light'] as const)
      it(`${width} ${scheme}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}`);
          await page.waitForSelector('[data-scene-ready] *');
          await settled(page);
          await page.waitForTimeout(500);
          const facts = await page.evaluate(() => ({
            sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            cut: [...document.querySelectorAll<HTMLElement>('[data-scene-ready] *')]
              .filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible')
              .map(el => (el.textContent ?? '').slice(0, 50)),
          }));
          console.log('FACTS warden ' + width + ' ' + scheme + ' ' + JSON.stringify(facts));
          await run.shot(page, `warden-${width}-${scheme}`, { fullPage: true });
          expect(run.errors).toEqual([]);
        }));
});
