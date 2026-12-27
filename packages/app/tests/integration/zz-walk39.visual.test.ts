/** THROWAWAY (never merged): a drawing for the settings pages at 1280: the cards as wide as the text above them (up to 44rem). */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: './fixtures/mobile-scene.tsx', from: import.meta.dir, shots: 'WALK39' });
const LOOK = 'theme=watercolour-light&style=paint&palette=watercolour&mode=light';
describe('settings choice', () => {
  it('logins wide', () =>
    scene.open({ width: 1280, height: 800, scheme: 'light' }, async (page, run) => {
      await run.goto(`/d/ws/settings/logins/logins?${LOOK}`);
      await page.waitForTimeout(1500);
      await settled(page, { within: 30_000 }).catch(() => undefined);
      const n = await page.evaluate(() => {
        let count = 0;
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('.fy-settings-page *'))) {
          const cs = getComputedStyle(el);
          const w = el.getBoundingClientRect().width;
          if (cs.maxWidth !== 'none' && w > 300 && w < 600) { el.style.maxWidth = '44rem'; count += 1; }
        }
        return count;
      });
      process.stdout.write(`WIDENED ${n}\n`);
      await page.waitForTimeout(500);
      await run.shot(page, 'set-logins-wide');
    }));
});
