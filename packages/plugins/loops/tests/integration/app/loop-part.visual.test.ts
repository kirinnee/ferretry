/**
 * The Loop part of a task in a real browser over invented data: three rounds, a ferret that waits for a free place and one value
 * nobody knows. Set `FY_LOOPPART_SHOTS_DIR` to keep `loop-part-<width>-<look>.png` (the newest round open) and
 * `loop-part-all-<width>-<look>.png` (every round open), at 390 and 1280 px, light and dark.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/loop-part-scene.tsx', from: import.meta.dir, shots: 'LOOPPART' });

describe('the Loop part of a task', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      it(`draws three rounds, a waiting ferret and a value not known at ${String(width)} px, ${mode}`, () =>
        scene.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/?theme=studio-${mode}`);
          await page.waitForSelector('[data-section="loop"]');
          await settled(page);
          expect(await page.locator('[data-round]').count()).toBe(3);

          // The most important first: one line on top, the totals with their names, the newest round open and the older ones closed.
          expect(await page.locator('[data-loop-headline]').textContent()).toBe(
            'Round 3 of 6: a reviewer works, 1 waits for a free place',
          );
          const totals = (await page.locator('[data-loop-totals]').textContent()) ?? '';
          for (const name of ['Time', 'Tokens', 'Money', 'Most context']) expect(totals).toContain(name);
          expect(totals).toContain('at least');
          expect(await page.locator('[data-loop-why]').textContent()).toBe(
            'The real figures may be higher: the usage of one reviewer is not known.',
          );
          expect(
            await page
              .locator('details[data-round][open]')
              .evaluateAll(all => all.map(each => each.getAttribute('data-round'))),
          ).toEqual(['3']);

          const text = (await page.locator('[data-section="loop"]').textContent()) ?? '';
          expect(text).toContain('not known');
          expect(text).toContain('waits for a free place');
          expect(text).toContain('Small notes');
          expect(text).toContain('must be fixed');
          expect(text).not.toContain('$0.00');
          expect(/\bneeds?\b/iu.test(text)).toBe(false);

          // The picture is the whole card: the page does not clip what is below the window (it did, which looked like a cut card).
          expect(
            await page.evaluate(() => document.body.scrollHeight - document.body.clientHeight),
          ).toBeLessThanOrEqual(1);
          // Every figure is on the screen: nothing hides behind a sideways scroll.
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBe(0);
          await run.shot(page, `loop-part-${String(width)}-${mode}`, { fullPage: true });

          // Every round open: the columns and the bars sit at the same x in every round, a model name stays on one line, and on a
          // phone a ferret is one line (state, role, minutes, money) with the rest smaller below it.
          await page.evaluate(() => {
            for (const each of document.querySelectorAll<HTMLDetailsElement>('details[data-round]')) each.open = true;
          });
          await settled(page);
          const facts = await page.evaluate(() => {
            const left = (selector: string) =>
              [...document.querySelectorAll('details[data-round]')].map(round =>
                Math.round(round.querySelector(selector)?.getBoundingClientRect().left ?? -1),
              );
            const oneLine = (element: Element) => {
              const range = document.createRange();
              range.selectNodeContents(element);
              return range.getClientRects().length === 1;
            };
            const middle = (element: Element | null) => {
              const box = element?.getBoundingClientRect();
              return box === undefined ? -1 : box.top + box.height / 2;
            };
            return {
              columns: [
                '.fy-loop-part__model',
                '.fy-loop-part__min',
                '.fy-loop-part__money',
                '.fy-loop-part__track',
              ].map(left),
              tracks: [...document.querySelectorAll('.fy-loop-part__track')].map(track =>
                Math.round(track.getBoundingClientRect().width),
              ),
              modelsOnOneLine: [...document.querySelectorAll('li[data-ferret] .fy-loop-part__model')].every(oneLine),
              sameLine: [...document.querySelectorAll('li[data-ferret]')].map(row => {
                const marks = [
                  middle(row.querySelector('.fy-loop-part__st')),
                  middle(row.querySelector('.fy-loop-part__role a') ?? row.querySelector('.fy-loop-part__role')),
                  middle(row.querySelector('.fy-loop-part__min')),
                  middle(row.querySelector('.fy-loop-part__money')),
                ];
                return Math.max(...marks) - Math.min(...marks);
              }),
              outside: [...document.querySelectorAll('[data-section="loop"] [data-cell]')].filter(
                cell => cell.getBoundingClientRect().right > document.documentElement.clientWidth + 1,
              ).length,
              rounds: [...document.querySelectorAll('details[data-round]')].map(round =>
                round.getAttribute('data-round'),
              ),
            };
          });
          for (const column of facts.columns) expect(new Set(column).size).toBe(1);
          // The same minutes are the same length everywhere: every bar's track is equally wide.
          expect(new Set(facts.tracks).size).toBe(1);
          expect(facts.modelsOnOneLine).toBe(true);
          for (const apart of facts.sameLine) expect(apart).toBeLessThan(10);
          expect(facts.outside).toBe(0);
          expect(facts.rounds).toEqual(['3', '2', '1']);
          await run.shot(page, `loop-part-all-${String(width)}-${mode}`, { fullPage: true });
          expect(run.errors).toEqual([]);
        }));
});
