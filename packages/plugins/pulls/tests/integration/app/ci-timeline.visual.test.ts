/**
 * THE CI TIMELINE in a real browser over fake data (`fixtures/ci-timeline-scene.tsx`): a finished run, a running run and
 * a matrix, in light and dark, at 390 and 1280 wide.
 *
 *  - on a phone the chart scrolls sideways INSIDE its own box and never the page, the job names stay while it scrolls,
 *    and Fit squeezes the whole run into the box; on a wide screen there is no Fit and nothing scrolls;
 *  - hover shows ONE ring and one readout; a live run has a now-line.
 *
 * The biggest run the contract allows (256 jobs x 500 steps) draws a bounded chart on a phone and lists the rest as text.
 *
 * Set `FY_CI_TIMELINE_SHOTS_DIR` to keep `<case>-<viewport>-<theme>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const visual = visualScene({ entry: 'fixtures/ci-timeline-scene.tsx', from: import.meta.dir, shots: 'CI_TIMELINE' });

const shotsDir = process.env.FY_CI_TIMELINE_SHOTS_DIR ?? '';

const VARIANTS = [
  { name: '1280-light', width: 1_280, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, phone: true, scheme: 'dark' },
] as const;
/** The sample: phone-light and desktop-dark. FY_VISUAL_GRID=full runs every cell. Every state still runs in each. */
const CELLS = cells(VARIANTS);
const CASES = ['finished', 'running', 'matrix'] as const;

describe('the CI timeline', () => {
  for (const variant of CELLS)
    it(`big ${variant.name}: a bounded chart, every folded mark reachable, the rest listed as text`, async () => {
      const context = await (await sharedChromium()).newContext({
        viewport: { width: variant.width, height: 2_400 },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
        colorScheme: variant.scheme,
      });
      const origin = visual.origin();
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      const problems: string[] = [];
      tab.on('pageerror', error => problems.push(error.message));
      try {
        await tab.goto(`${origin}/?theme=studio-${variant.scheme}&case=big`);
        await tab.waitForSelector('[data-scene-ready] [data-ci-timeline] [data-step]');
        // 24 job rows and the folded one; 12 steps and a folded mark in each: the same few hundred marks however big the run is.
        expect(await tab.locator('[data-ci-timeline-row]').count()).toBe(25);
        expect(await tab.locator('[data-mark]').count()).toBe(24 * 14 + 1);
        expect(await tab.locator('[data-ci-timeline-item]').count()).toBe(0);
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
        if (shotsDir !== '')
          await tab.locator('[data-ci-timeline]').screenshot({ path: join(shotsDir, `big-${variant.name}.png`) });
        // The folded jobs open the text list: one line per folded job, none of the 232 out of reach.
        await tab.locator('[data-ci-timeline-more] > summary').click();
        await tab.waitForSelector('[data-ci-timeline-item]');
        expect(await tab.locator('li[data-ci-timeline-item^="j"][data-status]').count()).toBe(232);
        expect(await tab.locator('[data-ci-timeline-more] > summary').textContent()).toBe(
          'List 232 shorter jobs and 11712 shorter steps',
        );
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
        await tab.evaluate(() => document.querySelector('[data-ci-timeline-more]')?.scrollIntoView());
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `big-list-${variant.name}.png`) });
        // The folded JOBS come first (they are the first half of the title), then the steps of the jobs that are drawn.
        const first = await tab
          .locator('[data-ci-timeline-more] [data-ci-timeline-item]')
          .first()
          .getAttribute('data-ci-timeline-item');
        expect(first).toBe('j24');
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const variant of cells(
    VARIANTS.flatMap(v => CASES.map(scene => ({ ...v, scene, scheme: scene.endsWith('dark') ? 'dark' : 'light' }))),
  ))
    for (const scene of CASES.filter(item => item === variant.scene)) {
      it(`${scene} ${variant.name}: drawn once, scrolls only inside its box on a phone, one ring on hover`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: variant.width, height: 900 },
          deviceScaleFactor: variant.phone ? 2 : 1,
          hasTouch: variant.phone,
          isMobile: variant.phone,
          colorScheme: variant.scheme,
        });
        const origin = visual.origin();
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        const problems: string[] = [];
        tab.on('pageerror', error => problems.push(error.message));
        try {
          await tab.goto(`${origin}/?theme=studio-${variant.scheme}&case=${scene}`);
          await tab.waitForSelector('[data-scene-ready] [data-ci-timeline] [data-step]');
          const overflow = await tab.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);

          const scroll = tab.locator('[data-ci-timeline-scroll]');
          const inner = await scroll.evaluate(box => box.scrollWidth - box.clientWidth);
          const fit = tab.locator('[data-ci-timeline-fit]');
          if (variant.phone) {
            expect(inner, 'the chart scrolls inside its own box').toBeGreaterThan(0);
            expect(await fit.count()).toBe(1);
          } else {
            expect(inner).toBeLessThanOrEqual(0);
            expect(await fit.count()).toBe(0);
          }

          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${scene}-${variant.name}.png`), fullPage: true });

          // The first view shows the answer: a live run opens at its now-line, a failed run at its failing bar.
          if (variant.phone && scene !== 'matrix') {
            const target = scene === 'running' ? '[data-now-line] line' : '[data-step="j1s1"]';
            const inside = await tab.evaluate(
              ([boxSel, targetSel]) => {
                const scrollBox = document.querySelector(boxSel as string)!.getBoundingClientRect();
                const mark = document.querySelector(targetSel as string)!.getBoundingClientRect();
                const names = document.querySelector('[data-ci-timeline-row]')!.getBoundingClientRect();
                return mark.left >= names.right - 1 && mark.left < scrollBox.right - 8;
              },
              ['[data-ci-timeline-scroll]', target],
            );
            expect(inside, 'the first view starts at the now-line / the failing step, clear of the names').toBe(true);
          }

          // Hover one step: one ring, the readout names it.
          const step = tab.locator('[data-mark="j0s0"]');
          await step.scrollIntoViewIfNeeded();
          const box = await step.boundingBox();
          if (box !== null) await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          if (!variant.phone) {
            expect(await tab.locator('[data-ring]').count()).toBe(1);
            expect(await tab.locator('[data-ci-timeline-readout]').textContent()).toContain('›');
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${scene}-${variant.name}-hover.png`), fullPage: true });
          }
          if (scene === 'running') expect(await tab.locator('[data-now-line]').count()).toBe(1);

          if (variant.phone) {
            await fit.click();
            expect(await fit.getAttribute('aria-pressed')).toBe('true');
            expect(await scroll.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${scene}-${variant.name}-fit.png`), fullPage: true });
          }
          expect(problems).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
});
