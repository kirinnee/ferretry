/**
 * The Loops rounds panel with a step back, in a real browser over fake data (`fixtures/round-detail-scene.tsx`: the REAL
 * `RoundDetailSections`): at a phone width (390) and a desktop width (1280), light and dark, with a short and with a long invariant.
 * The one row `Stepped back after round 3: <decision>, invariant: <invariant>` is drawn once, nothing scrolls sideways, and every
 * text run holds 4.5:1 against what is behind it. Set `FY_LOOPS_SHOTS_DIR` to keep a PNG per look. A layout check; the render check
 * on a real daemon is a separate act.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, textContrast, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const visual = visualScene({ entry: 'fixtures/round-detail-scene.tsx', from: import.meta.dir, shots: 'LOOPS' });

/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html,body{margin:0}';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;
const shotsDir = process.env.FY_LOOPS_SHOTS_DIR ?? '';
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1_280, height: 900 },
] as const;

describe('the step back row on the rounds panel', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v =>
      (['light', 'dark'] as const).map(mode => ({ ...v, mode, scheme: mode.endsWith('dark') ? 'dark' : 'light' })),
    ),
  ))
    for (const mode of (['light', 'dark'] as const).filter(item => item === viewport.mode))
      for (const long of [false, true])
        it(`${viewport.name} ${mode}${long ? ' with long words' : ''}: one row, no sideways scroll, readable`, async () => {
          const context = await (await sharedChromium()).newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: mode,
            reducedMotion: 'reduce',
            deviceScaleFactor: 2,
          });
          await context.addInitScript(FILL_PAGE);
          const origin = visual.origin();
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          try {
            const tab = await context.newPage();
            const errors: string[] = [];
            tab.on('pageerror', error => errors.push(error.message));
            await tab.goto(`${origin}/?theme=studio-${mode}${long ? '&long=1' : ''}`);
            await tab.waitForSelector('[data-step-back]', { state: 'visible' });
            expect(errors).toEqual([]);
            expect(await tab.locator('[data-step-back]').count()).toBe(1);
            const text = (await tab.locator('[data-step-back]').textContent()) ?? '';
            expect(text).toContain('Stepped back after round 3: redesign, invariant: ');
            expect(await tab.evaluate('document.documentElement.scrollWidth - window.innerWidth')).toBeLessThanOrEqual(
              0,
            );
            const row = await tab.locator('[data-step-back]').boundingBox();
            expect((row?.x ?? -1) + (row?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
            const contrast = await textContrast(tab, { within: '[data-scene]', floor: 4.5 });
            expect(contrast.checked).toBeGreaterThan(3);
            expect(contrast.failures).toEqual([]);
            if (shotsDir !== '')
              await tab.screenshot({
                animations: 'disabled',
                fullPage: true,
                path: join(shotsDir, `step-back-${viewport.name}-${mode}${long ? '-long' : ''}.png`),
              });
          } finally {
            await context.close();
          }
        });
});
