/**
 * CLOSING A BROWSER PAGE IN USE, in a real browser over fake data (`fixtures/browser-close-ask-scene.tsx`: the real page
 * list, close hook and shared dialog), at 390 and 1280 px, light and dark. A page a ferret drives asks ONCE (Keep it first
 * and focused, a 44 px target each); the person's own page closes with no dialog; a page that closed elsewhere stays as an
 * ended chip that only clears.
 *
 * Set `FY_BROWSER_CLOSE_ASK_SHOTS_DIR` to keep `close-ask-<width>-<mode>.png` and `ended-<width>-<mode>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { type ServedScene, serveScene } from '../../support/app/scene-page.ts';

setDefaultTimeout(120_000);
const shotsDir = process.env.FY_BROWSER_CLOSE_ASK_SHOTS_DIR ?? '';
let served: ServedScene;

beforeAll(async () => {
  served = await serveScene(import.meta.dir, 'fixtures/browser-close-ask-scene.tsx', 'browser-close-ask');
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);
afterAll(async () => {
  await served?.stop();
});

for (const [width, height] of [
  [390, 844],
  [1_280, 800],
] as const)
  for (const mode of ['light', 'dark'] as const)
    describe(`browser close ask ${width} ${mode}`, () => {
      it('asks once for a driven page, closes the person’s own at once, and clears an ended one', async () => {
        const browser = await sharedChromium();
        const phone = width < 768;
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: mode,
          deviceScaleFactor: phone ? 2 : 1,
          hasTouch: phone,
          isMobile: phone,
          reducedMotion: 'reduce',
        });
        try {
          const tab = await context.newPage();
          await tab.goto(`${served.origin}/?theme=studio-${mode}`);
          await tab.waitForSelector('[data-browser-pages]');
          await tab.addStyleTag({
            content: '*,*::before,*::after{transition:none!important;animation:none!important}',
          });
          const ended = tab.locator('[data-browser-page="p3"]');
          expect(await ended.isDisabled(), 'the ended chip cannot be opened').toBe(true);
          expect(await ended.textContent()).toContain('Ended');
          expect(await tab.locator('[aria-label="Clear old"]').count()).toBe(1);
          expect(
            await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBeLessThanOrEqual(0);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `ended-${width}-${mode}.png`) });

          await tab.click('[aria-label="Close app"]');
          await tab.waitForSelector('.fy-dialog__panel');
          const seen = await tab.evaluate(() => {
            const box = (selector: string) => {
              const rect = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
              return { right: rect.right, bottom: rect.bottom, height: rect.height };
            };
            return {
              panel: box('.fy-dialog__panel'),
              keep: box('[data-close-ask-keep]'),
              close: box('[data-close-ask-close]'),
              focused: document.activeElement?.hasAttribute('data-close-ask-keep') ?? false,
              words: document.querySelector('[data-close-ask-words]')?.textContent ?? '',
            };
          });
          expect(seen.panel.right).toBeLessThanOrEqual(width);
          expect(seen.panel.bottom).toBeLessThanOrEqual(height);
          expect(seen.keep.height).toBeGreaterThanOrEqual(44);
          expect(seen.close.height).toBeGreaterThanOrEqual(44);
          expect(seen.focused).toBe(true);
          expect(seen.words).toBe('Kit is using this page. Closing it ends what Kit is doing there.');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `close-ask-${width}-${mode}.png`) });
          await tab.click('[data-close-ask-keep]');
          expect(await tab.locator('[data-browser-page="p1"]').count()).toBe(1);

          // The person's own page closes at once: no dialog.
          await tab.click('[aria-label="Close docs"]');
          await tab.waitForSelector('[data-browser-page="p2"]', { state: 'detached' });
          expect(await tab.locator('.fy-dialog__panel').count()).toBe(0);

          await tab.click('[aria-label="Clear old"]');
          await tab.waitForSelector('[data-browser-page="p3"]', { state: 'detached' });
        } finally {
          await context.close();
        }
      });
    });
