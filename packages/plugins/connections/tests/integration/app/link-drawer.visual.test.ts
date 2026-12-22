/** The slow-connection notice in the drawer, on a phone: it opens in its own row, covers no list control, and each control takes its first tap. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({
  entry: '../../../../../app/tests/integration/fixtures/link-drawer-scene.tsx',
  from: import.meta.dir,
  server: true,
});
/** A browser that says saving data is on, so the slow-link mode turns on by itself. */
const SAVING_DATA = `Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true, effectiveType: '4g', rtt: 50, addEventListener() {}, removeEventListener() {} } });`;

describe('the slow-connection notice in the drawer (phone)', () => {
  it('opens in its own row, covers no list control, and every filter and the options take their first tap', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await page.addInitScript(SAVING_DATA);
      await run.goto('/d/ws/projects?theme=studio-light');
      await page.click('button[aria-label="Menu"]');
      await page.waitForSelector('.fy-drawer--overlay');
      await page.waitForSelector('.fy-drawer [data-ferret-list] [data-sbar-filter]');
      await page.click('.fy-drawer [data-link-indicator-button]');
      await page.waitForSelector('[data-link-indicator-panel]');
      const read = await page.evaluate(() => {
        const drawer = document.querySelector('.fy-drawer') as HTMLElement;
        const panel = document.querySelector('[data-link-indicator-panel]') as HTMLElement;
        const box = panel.getBoundingClientRect();
        const bar = (drawer.querySelector('.fy-drawer__bar') as HTMLElement).getBoundingClientRect();
        const list = (drawer.querySelector('[data-ferret-list]') as HTMLElement).getBoundingClientRect();
        return {
          inDrawer: drawer.contains(panel),
          position: getComputedStyle(panel).position,
          ownRow: box.top >= bar.bottom - 0.5 && box.bottom <= list.top + 0.5,
          unreachable: [...drawer.querySelectorAll<HTMLElement>('[data-sbar-filter], [data-sbar-options]')]
            .filter(control => {
              const at = control.getBoundingClientRect();
              const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
              return !(hit !== null && (hit === control || control.contains(hit)));
            })
            .map(control => control.getAttribute('data-sbar-filter') ?? 'options'),
        };
      });
      expect(read.inDrawer, 'the notice is drawn inside the drawer').toBe(true);
      expect(read.position, 'in the flow, not an overlay').not.toBe('fixed');
      expect(read.ownRow, 'its own row between the toolbar and the list').toBe(true);
      expect(read.unreachable, 'nothing under the notice is covered').toEqual([]);
      for (const mode of ['all', 'auto', 'interactive']) {
        const selector = `.fy-drawer [data-sbar-filter="${mode}"]`;
        await page.locator(selector).tap();
        expect(await page.locator(selector).getAttribute('aria-pressed'), `${mode} is selected on its first tap`).toBe(
          'true',
        );
        expect(await page.locator('[data-link-indicator-panel]').count(), 'the notice stays open').toBe(1);
      }
      await page.locator('.fy-drawer [data-sbar-options]').tap();
      expect(await page.locator('.fy-drawer [data-sbar-options]').getAttribute('aria-expanded')).toBe('true');
      expect(run.errors).toEqual([]);
    }));
});
