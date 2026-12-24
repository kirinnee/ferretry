/**
 * The Insights Overview with ferrets running, in a real browser over invented data: the running part of the Over time chart is
 * striped and named in the legend and the readout, the "Running now" line says they are in the numbers, the gaps line says how many
 * are not counted yet, a daemon that does not know the question gets the old page, and a phone has no sideways scroll.
 * Set `FY_INSIGHTS_SHOTS_DIR` to keep `<scene>-<width>-<look>-<step>.png`.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/insights-running-scene.tsx', from: import.meta.dir, shots: 'INSIGHTS' });

const LOOKS = [
  { name: 'studio-light', query: 'theme=studio-light', scheme: 'light' as const },
  { name: 'studio-dark', query: 'theme=studio-dark', scheme: 'dark' as const },
  { name: 'paint-watercolour-light', query: 'look=paint-watercolour-light', scheme: 'light' as const },
  { name: 'paint-watercolour-dark', query: 'look=paint-watercolour-dark', scheme: 'dark' as const },
];
const WIDTHS = [390, 1280];

/** The few parts of a browser page the pictures use (the browser library is the app package's, not this one's). */
interface Page {
  evaluate<T>(run: () => T): Promise<T>;
  viewportSize(): { width: number; height: number } | null;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
}

/** The whole page in one picture: the window is made as tall as the page, so nothing below the first screen is left unpainted. */
const tall = async (
  run: { readonly shot: (page: never, name: string) => Promise<void> },
  page: Page & Parameters<typeof settled>[0],
  name: string,
): Promise<void> => {
  const height = await page.evaluate(() =>
    Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)),
  );
  const size = page.viewportSize();
  if (size !== null) await page.setViewportSize({ width: size.width, height: Math.min(height + 8, 6000) });
  await settled(page);
  await run.shot(page as never, name);
  if (size !== null) await page.setViewportSize(size);
};

describe('the System page last hour with the lower-bound mark drawn as dots', () => {
  for (const width of WIDTHS)
    for (const look of LOOKS)
      it(`shows the dotted "not read" bars at ${String(width)} px (${look.name})`, () =>
        scene.open({ width, scheme: look.scheme }, async (page, run) => {
          await run.goto(`/?${look.query}&scene=system`);
          await page.waitForSelector('[data-system-history]');
          await settled(page);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBe(0);
          expect((await page.locator('[data-system-history]').textContent()) ?? '').toContain(
            'Not read at that moment',
          );
          await tall(run, page, `system-${String(width)}-${look.name}`);
        }));
});

describe('Insights with ferrets running', () => {
  for (const width of WIDTHS)
    for (const look of LOOKS)
      it(`stripes the running part at ${String(width)} px (${look.name})`, () =>
        scene.open({ width, scheme: look.scheme }, async (page, run) => {
          await run.goto(`/?${look.query}&scene=live`);
          await page.waitForSelector('[data-analytics-running]');
          await page.locator('[data-fold="over-time"] [data-fold-toggle]').click();
          await page.waitForSelector('[data-chart-legend="running"]');
          await settled(page);
          const fits = () =>
            page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(await fits()).toBe(0);
          // the words
          const line = (await page.locator('[data-analytics-running]').textContent()) ?? '';
          // ONE sentence with ONE total: 6 running, 3 not counted yet (and no claim that the others are "in the numbers below")
          expect(line).toContain('6 ferrets running, 3 not counted yet.');
          expect(line).not.toContain('in the numbers below');
          expect(line).not.toContain('join the numbers below');
          // the three notes are in ONE fold, closed at the start with the counts in its heading
          expect(await page.locator('[data-analytics-recount]').count()).toBe(0);
          expect((await page.locator('[data-fold="about-numbers"]').textContent()) ?? '').toContain(
            '2 not counted again yet · 1 keeps an old price · 1 counted at least · 1 just ended',
          );
          await page.locator('[data-fold="about-numbers"] [data-fold-toggle]').click();
          await page.waitForSelector('[data-analytics-recount]');
          await settled(page);
          expect(await fits()).toBe(0);
          expect((await page.locator('[data-analytics-keeps-old-price]').textContent()) ?? '').toContain(
            '1 session keeps its old price: its conversation cannot be read.',
          );
          expect((await page.locator('[data-analytics-at-least]').textContent()) ?? '').toContain(
            '1 session is counted at least: part of its figures is not known.',
          );
          // the cost says "at least" before the total, small, and still fits
          expect((await page.locator('[data-analytics-figure="Equivalent API cost"]').textContent()) ?? '').toContain(
            'at least',
          );
          expect(await fits()).toBe(0);
          const gaps = (await page.locator('[data-analytics-running-gaps]').textContent()) ?? '';
          expect(gaps).toContain('1 ferret just ended');
          expect(gaps).not.toContain('not counted yet');
          // the old-rules line: one short line, from the answer's own number (the two flagged sessions are in the window)
          expect((await page.locator('[data-analytics-recount]').textContent()) ?? '').toContain(
            '2 sessions are not counted again yet:',
          );
          // the stripes: the legend swatch and at least one bar carry them, and the legend says so in words
          expect(await page.locator('[data-chart-legend="running"]').textContent()).toContain('Still running');
          expect(await page.locator('[data-chart-point] [data-chart-striped]').count()).toBeGreaterThan(0);
          await tall(run, page, `live-${String(width)}-${look.name}-over-time`);
          // the readout of a bar says how much of it is still running
          await page.locator('[data-chart-point]').last().hover();
          await settled(page);
          expect((await page.locator('[data-chart-readout]').textContent()) ?? '').toContain('still running');
          expect(run.errors).toEqual([]);
        }));

  for (const width of WIDTHS)
    it(`gives a daemon that does not know the question the old page at ${String(width)} px`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light&scene=old');
        await page.waitForSelector('[data-analytics-running]');
        await page.locator('[data-fold="over-time"] [data-fold-toggle]').click();
        await page.waitForSelector('[data-chart-point]');
        await settled(page);
        expect((await page.locator('[data-analytics-running]').textContent()) ?? '').toContain(
          'join the numbers below when they end',
        );
        expect(await page.locator('[data-analytics-running-gaps]').count()).toBe(0);
        expect(await page.locator('[data-chart-legend="running"]').count()).toBe(0);
        await tall(run, page, `old-${String(width)}-studio-light-over-time`);
        expect(run.errors).toEqual([]);
      }));

  it('says nothing about running ferrets when none run', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&scene=none');
      await page.waitForSelector('[data-analytics-status]');
      await page.locator('[data-fold="over-time"] [data-fold-toggle]').click();
      await page.waitForSelector('[data-chart-point]');
      await settled(page);
      expect(await page.locator('[data-analytics-running-gaps]').count()).toBe(0);
      expect(await page.locator('[data-chart-legend="running"]').count()).toBe(0);
      expect(run.errors).toEqual([]);
    }));
});
