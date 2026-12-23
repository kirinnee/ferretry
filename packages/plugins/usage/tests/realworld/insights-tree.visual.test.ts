/**
 * The Top sessions of the Insights Overview in a real browser over invented data, with the SAME sessions answered as an old daemon does
 * (`tree` empty: every ferret alone) and as this one does (`tree` = the root of the pack): fewer, larger lines, a lead that is not in
 * the answer is named from the running list (or its id) and says its own cost is not counted. Set `FY_INSIGHTS_SHOTS_DIR` to keep
 * `<scene>-<width>-<look>-<step>.png`.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/insights-tree-scene.tsx', from: import.meta.dir, shots: 'INSIGHTS' });
const WIDTHS = [390, 1280];

describe('Insights, Top sessions with packs', () => {
  for (const width of WIDTHS)
    for (const data of ['before', 'after'] as const)
      it(`lists ${data === 'before' ? 'every ferret alone' : 'packs'} at ${String(width)} px`, () =>
        scene.open({ width, scheme: 'light' }, async (page, run) => {
          await run.goto(`/?theme=studio-light&data=${data}`);
          await page.waitForSelector('[data-fold="top-sessions"]');
          await page.locator('[data-fold="top-sessions"] [data-fold-toggle]').click();
          await page.waitForSelector('[data-top-session]');
          // Five lines show first; the whole list is read here.
          await page.locator('[data-fold="top-sessions"] button', { hasText: 'See all' }).click();
          await settled(page);
          await settled(page);
          const lines = await page.locator('[data-top-session]').count();
          const text = (await page.locator('[data-fold="top-sessions"]').textContent()) ?? '';
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBe(0);
          if (data === 'before') {
            expect(lines).toBe(12);
            expect(text).not.toContain('its own session is not counted here');
          } else {
            // six lines: Fix the flaky test (+3), Docs sweep (+1), Release train (+2), old-lead (+2), two single sessions
            expect(lines).toBe(6);
            expect(await page.locator('[data-top-session="rel-lead"]').textContent()).toContain('Release train');
            expect(await page.locator('[data-top-session="rel-lead"]').textContent()).toContain(
              'its own session is not counted here',
            );
            expect(await page.locator('[data-top-session="old-lead"]').textContent()).toContain('old-lead');
            expect(text).not.toContain('Build the cask');
          }
          const height = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
          const size = page.viewportSize();
          if (size !== null) await page.setViewportSize({ width: size.width, height: Math.min(height + 8, 6000) });
          await settled(page);
          await run.shot(page, `top-${data}-${String(width)}-studio-light-top-sessions`);
          expect(run.errors).toEqual([]);
        }));
});
