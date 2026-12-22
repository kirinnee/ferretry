/**
 * SETTINGS › LESSONS, in a real browser over a fake daemon (`fixtures/lessons-settings-scene.tsx`): each ferret's
 * Turn on / Turn off sits level with its On / Off chip and in the same column as the rows above and below it, and the Global
 * lessons box is at least five lines tall, so a rule is read without scrolling inside it.
 *
 * Set `FY_LESSONS_SETTINGS_SHOTS_DIR` to keep `<viewport>-<scheme>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({
  entry: 'fixtures/lessons-settings-scene.tsx',
  from: import.meta.dir,
  shots: 'LESSONS_SETTINGS',
});

const shotsDir = process.env.FY_LESSONS_SETTINGS_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '768', width: 768, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('Settings › Lessons, drawn in a browser', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v =>
      (['light', 'dark'] as const).map(mode => ({ ...v, mode, scheme: mode.endsWith('dark') ? 'dark' : 'light' })),
    ),
  ))
    for (const mode of (['light', 'dark'] as const).filter(item => item === viewport.mode))
      it(`aligns each ferret's switch with its row and gives the Global lessons box five lines (${viewport.name}, ${mode})`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          deviceScaleFactor: viewport.phone ? 2 : 1,
          ...(viewport.phone ? { isMobile: true, hasTouch: true } : {}),
        });
        const origin = visual.origin();
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.goto(`${origin}/?theme=studio-${mode}`);
        await tab.waitForSelector('[data-scene="ready"]');
        if (shotsDir !== '')
          await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${mode}.png`), fullPage: true });
        const measured = await tab.evaluate(() => {
          const rows = [...document.querySelectorAll<HTMLElement>('[data-lessons-ferret]')].map(row => {
            const box = row.getBoundingClientRect();
            const button = row.querySelector('button')?.getBoundingClientRect();
            const chip = [...row.querySelectorAll('span')]
              .find(node => ['On', 'Off'].includes((node.textContent ?? '').trim()) && node.children.length === 0)
              ?.getBoundingClientRect();
            return {
              buttonLeft: button?.left ?? 0,
              buttonRight: button?.right ?? 0,
              buttonCenter: ((button?.top ?? 0) + (button?.bottom ?? 0)) / 2,
              rowCenter: (box.top + box.bottom) / 2,
              chipCenter: ((chip?.top ?? 0) + (chip?.bottom ?? 0)) / 2,
              chipLeft: chip?.left ?? 0,
            };
          });
          const names = [...document.querySelectorAll<HTMLElement>('[data-lessons-ferret]')].map(row =>
            (row.querySelector('[id$="-label"]')?.textContent ?? '').trim(),
          );
          const area = document.querySelector<HTMLTextAreaElement>('[data-global-lessons] textarea');
          const line = parseFloat(getComputedStyle(area as Element).lineHeight);
          return { rows, names, areaHeight: area?.getBoundingClientRect().height ?? 0, line };
        });
        expect(measured.rows.length).toBe(5);
        expect(measured.names, 'a gone ferret shows its stored name, not its id').toEqual([
          'Hadi',
          'Mira',
          'Oden',
          'Zed',
          'ferret-g…',
        ]);
        for (const row of measured.rows) {
          expect(Math.abs(row.buttonCenter - row.rowCenter), 'the button is level with its row').toBeLessThanOrEqual(1);
          expect(Math.abs(row.buttonCenter - row.chipCenter), 'the button is level with its chip').toBeLessThanOrEqual(
            1,
          );
        }
        // One column: every row's button starts, and ends, at the same x.
        const lefts = measured.rows.map(row => Math.round(row.buttonLeft));
        const rights = measured.rows.map(row => Math.round(row.buttonRight));
        expect(new Set(lefts).size, `buttons start at one x (${lefts.join(', ')})`).toBe(1);
        expect(new Set(rights).size, `buttons end at one x (${rights.join(', ')})`).toBe(1);
        expect(measured.areaHeight, 'the box shows at least five lines').toBeGreaterThanOrEqual(measured.line * 5);
        await context.close();
      });
});
