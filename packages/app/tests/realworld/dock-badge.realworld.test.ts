/**
 * J5 (UI pass, 26 Dec 2026): THE NUMBER OVER THE INBOX ICON AT THE BOTTOM LEFT OF THE PHONE'S MENU. It sat 4 px from the cell's right edge
 * and covered the icon's right half, so one saw no tray any more. Now the pill is 16 px high, stands at the icon's top right CORNER
 * (its left edge at the icon's right third) and covers at most a third of the icon. Real browser over the real app
 * (`fixtures/mobile-scene.tsx`), the menu opened, Paint dark, 390 x 844; the numbers are printed as `J5 ...`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'LOOK_PAGES',
});

describe('the number over a bottom icon (J5)', () => {
  it('stands at the icon corner, 16 px high, and covers at most a third of the icon', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws/ferrets?theme=watercolour-dark&style=paint');
      await page.waitForSelector('button[aria-label="Menu"]', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      await page.click('button[aria-label="Menu"]');
      await page.waitForSelector('.fy-nav--dock-icons .fy-nav__badge', { timeout: 30_000 });
      await settled(page, { within: 30_000 });
      const read = await page.evaluate(() =>
        [...document.querySelectorAll('.fy-nav--dock-icons .fy-nav__badge')].map(badge => {
          const item = badge.closest('.fy-nav__item') as Element;
          const icon = item.querySelector('svg') as Element;
          const b = badge.getBoundingClientRect();
          const i = icon.getBoundingClientRect();
          const overlapW = Math.max(0, Math.min(b.right, i.right) - Math.max(b.left, i.left));
          const overlapH = Math.max(0, Math.min(b.bottom, i.bottom) - Math.max(b.top, i.top));
          return {
            text: (badge.textContent ?? '').trim(),
            badge: {
              left: Math.round(b.left),
              top: Math.round(b.top),
              width: Math.round(b.width),
              height: Math.round(b.height),
            },
            icon: {
              left: Math.round(i.left),
              top: Math.round(i.top),
              width: Math.round(i.width),
              height: Math.round(i.height),
            },
            covered: Math.round(((overlapW * overlapH) / (i.width * i.height)) * 100),
            insideCell: b.right <= item.getBoundingClientRect().right + 0.5,
            ring: getComputedStyle(badge).boxShadow,
          };
        }),
      );
      for (const one of read) process.stdout.write(`J5 ${JSON.stringify(one)}\n`);
      await run.shot(page, '390-dock');
      expect(read.length, 'a bottom icon wears a number').toBeGreaterThan(0);
      for (const one of read) {
        expect(one.badge.height, `"${one.text}" is 16 px high`).toBe(16);
        expect(one.covered, `"${one.text}" covers ${one.covered} % of its icon (a third at most)`).toBeLessThanOrEqual(
          35,
        );
        expect(one.badge.left, `"${one.text}" starts at the icon's right third`).toBeGreaterThanOrEqual(
          one.icon.left + Math.floor((one.icon.width * 2) / 3) - 1,
        );
        expect(one.ring, `"${one.text}" has a 2 px ring`).toContain('2px');
        expect(one.insideCell, `"${one.text}" stays inside its cell`).toBe(true);
      }
      expect(run.errors).toEqual([]);
    }));
});
