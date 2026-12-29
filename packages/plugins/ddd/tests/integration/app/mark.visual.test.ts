/** The context section on the head of a task's, a topic's and an item's page: Paint light and dark at 390 and 1280, and what draws nothing. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/mark-scene.tsx', from: import.meta.dir, shots: 'DDD_MARK' });

const LOOKS = [
  ['light', 'theme=watercolour-light&style=paint'],
  ['dark', 'theme=watercolour-dark&style=paint'],
] as const;
const PAGES = ['task', 'topic', 'item'] as const;

/** Every check is a step of one browser test per width, so the browser tests stay as many as the cap allows. */
describe('the context section in a browser', () => {
  for (const width of [390, 1280]) {
    it(`draws on the three pages in Paint light and dark at ${width} and never makes the page wider`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        for (const [mode, query] of LOOKS) {
          for (const which of PAGES) {
            for (const answer of ['orders', 'crossings'] as const) {
              await run.goto(`/?${query}&page=${which}&answer=${answer}`);
              await page.waitForSelector('[data-ddd]');
              expect(await page.textContent('.kt-badge')).toBe('Orders');
              expect(await page.getAttribute('.kt-badge', 'title')).toBe('Stands in the bounded context Orders');
              expect(await page.$$eval('[data-ddd] li', nodes => nodes.length)).toBe(answer === 'orders' ? 3 : 5);
              expect(await page.$$eval('[data-ddd] button, [data-ddd] a, [data-ddd] input', n => n.length)).toBe(0);
              // under the facts, above the parts
              const order = await page.evaluate(() => {
                const top = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1;
                return [top('[data-fact]'), top('[data-ddd]'), top('[data-below]')];
              });
              expect(
                [...order].sort((a, b) => a - b),
                `${which} ${answer}`,
              ).toEqual(order);
              if (answer === 'crossings') {
                const weights = await page.$$eval('[data-ddd] li', nodes =>
                  nodes.map(node => [node.hasAttribute('data-crossing'), getComputedStyle(node).fontWeight]),
                );
                const stood = weights.filter(([crossing]) => crossing).map(([, weight]) => weight);
                const plain = weights.filter(([crossing]) => !crossing).map(([, weight]) => weight);
                expect(stood.length).toBe(2);
                for (const weight of stood) expect(Number(weight)).toBeGreaterThan(Number(plain[0]));
                // a crossing is told by its weight, not by a warning colour
                expect(
                  await page.$$eval(
                    '[data-ddd] li',
                    nodes => new Set(nodes.map(node => getComputedStyle(node).color)).size,
                  ),
                ).toBe(1);
              }
              expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
              await settled(page);
              if (answer === 'crossings') await run.shot(page, `ddd-${which}-paint-${width}-${mode}`);
            }
          }
        }
        expect(run.errors).toEqual([]);
      }));
  }

  it('holds a long name and twelve long lines at 320 without a sideways scroll, in every page head', () =>
    scene.open({ width: 320, scheme: 'light' }, async (page, run) => {
      for (const which of PAGES) {
        for (const answer of ['long', 'many'] as const) {
          await run.goto(`/?theme=watercolour-light&style=paint&page=${which}&answer=${answer}`);
          await page.waitForSelector('[data-ddd]');
          expect(await page.$$eval('[data-ddd] li', nodes => nodes.length)).toBe(answer === 'long' ? 3 : 12);
          const fits = await page.evaluate(() => {
            const wide = [...document.querySelectorAll('[data-ddd], [data-ddd] *')].filter(
              node => node.getBoundingClientRect().right > window.innerWidth + 0.5,
            );
            return { page: document.documentElement.scrollWidth <= window.innerWidth, wide: wide.length };
          });
          expect(fits, `${which} ${answer}`).toEqual({ page: true, wide: 0 });
          await settled(page);
          if (which === 'item') await run.shot(page, `ddd-${answer}-paint-320-light`);
        }
      }
      expect(run.errors).toEqual([]);
    }));

  it('draws no box, no words and no gap for nothing, a 404, an older computer and a failure', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      for (const which of PAGES) {
        let baseline: number | undefined;
        for (const answer of ['empty', 'missing', 'older', 'failed'] as const) {
          await run.goto(`/?theme=watercolour-light&style=paint&page=${which}&answer=${answer}`);
          await page.waitForSelector('[data-below]');
          await settled(page);
          expect(await page.$('[data-ddd]'), `${which} ${answer}`).toBeNull();
          expect(await page.$('[role="alert"]')).toBeNull();
          expect(await page.textContent('main')).not.toMatch(/context|error|could not|loading/iu);
          // the slot's own wrapper holds no height either: the facts and the parts keep their place
          expect(
            await page.evaluate(() => document.querySelector('[data-slot]')?.getBoundingClientRect().height ?? 0),
            `${which} ${answer}`,
          ).toBe(0);
          const below = await page.evaluate(
            () => document.querySelector('[data-below]')?.getBoundingClientRect().top ?? -1,
          );
          baseline ??= below;
          expect(below).toBe(baseline);
        }
      }
      expect(run.errors).toEqual([]);
    }));
});
