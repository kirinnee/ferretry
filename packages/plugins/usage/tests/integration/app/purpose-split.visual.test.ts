/**
 * W-09: THE "BY PURPOSE" PANEL ON INSIGHTS, in a real browser over the fake machine (`mobile-scene.tsx`, no daemon) at a
 * phone and a desktop width, light and dark, in the default style (Studio) and the roundest ones (Gen Z, Neumorphism).
 *
 * The panel lists every purpose a ferret was started for plus "Unlabelled" for the ones that named none, each with its
 * session count, so the groups account for every session; it stays inside the page and round-safe in every look.
 *
 * Set `FY_VB4_SHOTS_DIR` to keep `<style>-<width>-<scheme>.png` of the panel.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { cells, describeRoundMisses, roundSafeMisses, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const shotsDir = process.env.FY_VB4_SHOTS_DIR ?? '';
/** The real app over the fake machine (`mobile-scene.tsx`, no daemon), started once by the shared scene helper. */
const app = visualScene({
  entry: '../../../../../app/tests/integration/fixtures/mobile-scene.tsx',
  from: import.meta.dir,
  server: true,
  context: { deviceScaleFactor: 2, timezoneId: 'America/Los_Angeles', locale: 'en-US', reducedMotion: 'reduce' },
});
if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });

const SETTLE_EVERY_MS = 50;
const SETTLE_UP_TO_MS = 10_000;

/**
 * The round-safe misses once the measure is STABLE. On a cold server the stats grid ("Cost Tokens Turns Active…") is still
 * filling in when the panel text first appears, and a read taken then lists boxes that are about to move (9 misses on the first
 * run on a fresh server, none on the next). So the page is settled first, then re-read every 50 ms until two reads agree, for up to 10 s; a real
 * miss is the same on every read, so it still fails, with the last read.
 */
const settledRoundMisses = async (page: Page): Promise<Awaited<ReturnType<typeof roundSafeMisses>>> => {
  await settled(page);
  const deadline = Date.now() + SETTLE_UP_TO_MS;
  let previous = await roundSafeMisses(page);
  while (Date.now() < deadline) {
    await page.waitForTimeout(SETTLE_EVERY_MS);
    const current = await roundSafeMisses(page);
    if (JSON.stringify(current) === JSON.stringify(previous)) return current;
    previous = current;
  }
  return previous;
};

const LOOKS = [
  { style: 'studio', palette: 'studio' },
  { style: 'genz', palette: 'vaporwave' },
  { style: 'neumorphism', palette: 'afterglow' },
] as const;
const WIDTHS = [
  { width: 390, height: 844, phone: true },
  { width: 1440, height: 1000, phone: false },
] as const;

// Riskiest look first (the sample takes the first match): a default run is phone-light and desktop-dark in Neumorphism; FY_VISUAL_GRID=full runs all twelve.
const GRID = [...LOOKS]
  .reverse()
  .flatMap(look =>
    WIDTHS.flatMap(size => (['light', 'dark'] as const).map(scheme => ({ look, size, width: size.width, scheme }))),
  );

for (const { look, size, scheme } of cells(GRID, { sample: ['look'] }))
  describe(`insights by purpose: ${look.style} ${size.width} ${scheme}`, () => {
    it('lists every purpose and Unlabelled, inside the page and round-safe', async () => {
      await app.open({ width: size.width, height: size.height, phone: size.phone, scheme }, async (page, run) => {
        await run.goto(
          `/d/ws/insights?theme=${look.palette}-${scheme}&style=${look.style}&palette=${look.palette}&mode=${scheme}`,
        );
        const panel = page.locator('[data-analytics-split="purpose"]');
        await panel.waitFor({ timeout: 30_000 });
        await page.waitForFunction(
          () =>
            (document.querySelector('[data-analytics-split="purpose"]') as HTMLElement | null)?.innerText.includes(
              'implementation',
            ),
          undefined,
          { timeout: 30_000 },
        );
        const text = (await panel.innerText()).toLowerCase();
        expect(text).toContain('by purpose');
        for (const word of ['implementation', 'review', 'comms', 'planning', 'other', 'unlabelled'])
          expect(text, `the panel names ${word}`).toContain(word);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
          'the page does not scroll sideways',
        ).toBeLessThanOrEqual(0);
        const misses = await settledRoundMisses(page);
        expect(misses, describeRoundMisses(misses)).toEqual([]);
        if (shotsDir !== '') {
          await panel.scrollIntoViewIfNeeded();
          await panel.screenshot({ path: join(shotsDir, `${look.style}-${size.width}-${scheme}.png`) });
        }
      });
    });
  });
