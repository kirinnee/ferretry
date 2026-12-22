/**
 * SETTINGS › PACK MODE in a real browser, on a phone and a desktop, in light and dark, over fake routes
 * (`fixtures/pack-settings-scene.tsx`): the real tab and the stylesheet that ships; no daemon.
 *
 * The filled page keeps its words and never scrolls sideways; a save that loosens (Jev decides) is held and the page says
 * it waits for the owner's confirmation. Set `FY_PACK_SETTINGS_SHOTS_DIR` to keep `<viewport>-<scheme>-<view>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const visual = visualScene({
  entry: 'fixtures/pack-settings-scene.tsx',
  from: import.meta.dir,
  shots: 'PACK_SETTINGS',
});

const shotsDir = process.env.FY_PACK_SETTINGS_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('Settings › Pack mode', () => {
  for (const viewport of cells(VIEWPORTS.flatMap(v => (['light', 'dark'] as const).map(scheme => ({ ...v, scheme })))))
    for (const scheme of (['light', 'dark'] as const).filter(item => item === viewport.scheme))
      for (const view of ['filled', 'held'] as const)
        it(`draws the ${view} page whole, with no sideways scroll (${viewport.name}, ${scheme})`, async () => {
          const context = await (await sharedChromium()).newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: scheme,
            deviceScaleFactor: viewport.phone ? 2 : 1,
            hasTouch: viewport.phone,
            isMobile: viewport.phone,
          });
          const origin = visual.origin();
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          try {
            const tab = await context.newPage();
            await tab.goto(`${origin}/?theme=studio-${scheme}`);
            await tab.waitForSelector('[data-pack-settings]');
            if (view === 'held') {
              await tab.click('[data-choice="jev"]');
              await tab.getByRole('button', { name: 'Apply' }).click();
              await tab.waitForSelector('[data-pack-outcome="pending"]');
            }
            await tab.evaluate(
              () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
            );
            const text = await tab.evaluate(() => document.body.innerText);
            for (const word of ['Pack mode on this machine', 'Helpers for an interactive ferret', 'Deepest nesting'])
              expect(text).toContain(word);
            if (view === 'held') {
              expect(text).toContain('not in effect until you confirm it');
              expect(text).toContain('Jev decides which model each helper runs on');
            } else expect(text).not.toContain('not in effect');
            const overflow = await tab.evaluate(
              () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
            );
            expect(overflow, 'the page does not scroll sideways').toBeLessThanOrEqual(0);
            if (shotsDir !== '') {
              // Size the window to the page so every card is painted (a full-page capture leaves the lower cards blank).
              const height = await tab.evaluate(() => document.documentElement.scrollHeight);
              await tab.setViewportSize({ width: viewport.width, height });
              await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${view}.png`) });
            }
          } finally {
            await context.close();
          }
        });

  it('lines the Limits inputs up on one grid, the lone last one under its neighbour (1280)', async () => {
    const context = await (await sharedChromium()).newContext({
      viewport: { width: 1_280, height: 800 },
      colorScheme: 'dark',
    });
    try {
      const tab = await context.newPage();
      await tab.goto(`${visual.origin()}/?theme=studio-dark`);
      await tab.waitForSelector('[data-pack-settings]');
      const box = async (key: string) =>
        await tab.evaluate((k: string) => {
          const r = document.querySelector(`[data-pack-number="${k}"]`)?.getBoundingClientRect();
          return { left: Math.round(r?.left ?? -1), right: Math.round(r?.right ?? -1) };
        }, key);
      const first = await box('interactiveChildren');
      const second = await box('autoChildren');
      const last = await box('maxDepth');
      expect(second.left, 'two to a line').toBeGreaterThan(first.right);
      expect(last, "the lone input sits exactly under the first column's input").toEqual(first);
    } finally {
      await context.close();
    }
  });
});
