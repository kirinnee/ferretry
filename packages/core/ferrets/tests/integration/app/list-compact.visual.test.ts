/** The compact ferret list in a phone's drawer: one line per ferret, a suffix only for the worktree, a chip only when high, the badge inside. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/compact-list-scene.tsx', from: import.meta.dir });

describe('the compact ferret list (phone)', () => {
  it('draws one line per ferret with only the worktree suffixed and only the high chip, and the options badge opens its menu', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light');
      await page.waitForSelector('[data-sbar-session]');
      await page.waitForSelector('[data-sbar-options-badge]');
      await settled(page);
      const read = await page.evaluate(() => {
        const box = (node: Element) => node.getBoundingClientRect();
        const drawer = box(document.querySelector('[data-drawer-box]') as Element);
        const rows = [...document.querySelectorAll('[data-sbar-session]')].map(row => ({
          id: row.getAttribute('data-sbar-session'),
          height: box(row).height,
          ask: row.querySelector('[data-sbar-ask]')?.getAttribute('title') ?? null,
          dir: row.querySelector('[data-sbar-dir]')?.textContent ?? null,
          chip: row.querySelector('[data-quota-mark]')?.textContent ?? null,
        }));
        return { drawer, rows, badge: box(document.querySelector('[data-sbar-options-badge]') as Element) };
      });
      expect(read.rows.map(row => row.id)).toEqual(['f-1', 'f-2', 'f-3', 'f-4', 'f-5']);
      expect(read.rows[1]?.ask, 'the question is the icon’s tooltip').toBe('Which branch should this go on?');
      for (const row of read.rows) {
        expect(row.height, `${row.id} is one line`).toBeLessThanOrEqual(48);
        expect(row.height, `${row.id} keeps the 24px target`).toBeGreaterThanOrEqual(24);
      }
      expect(
        read.rows.map(row => row.dir),
        'only the worktree differs from its group',
      ).toEqual([null, null, 'queue-tab', null, null]);
      expect(
        read.rows.map(row => row.chip !== null),
        'only the 72% login shows a chip',
      ).toEqual([false, false, true, true, false]);
      expect(read.rows[2]?.chip).toBe('5h 72%');
      expect(read.badge.right, 'the ⋯ badge is inside the panel').toBeLessThanOrEqual(read.drawer.right);
      expect(read.badge.top).toBeGreaterThanOrEqual(read.drawer.top);
      await page.locator('[data-sbar-options-badge]').tap();
      expect(await page.locator('[data-sbar-options]').getAttribute('aria-expanded')).toBe('true');
      expect(run.errors).toEqual([]);
    }));
});
