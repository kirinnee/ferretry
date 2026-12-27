/**
 * THE CARDS OF AN AGENDA ITEM, in a real browser over the real app and the fake machine (`fixtures/mobile-scene.tsx?asks=1&cards=<kind>`): every item is drawn
 * as named cards with their own ground and a border all round (no left stripe), a program's facts stand before the first answer button, a permission is never
 * "What you wanted", and a closed item opens with "Your answer". At 390 and 1280, dark and light. Set FY_CARDS_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'CARDS',
});

const KINDS = ['permission', 'merge', 'notice', 'spec', 'closed'] as const;

describe('the cards of an agenda item', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      for (const kind of KINDS)
        it(`${kind} at ${width} px, ${scheme}`, () =>
          scene.open({ width, height: 900, scheme }, async (page, run) => {
            await run.goto(`/d/ws/agenda/zoe/A1?asks=1&cards=${kind}`);
            await page.waitForSelector('[data-ask-part], [data-ask-answer]', { timeout: 60_000 });
            await settled(page, { within: 30_000 });
            await run.shot(page, `${kind}-${width}-${scheme}`);
            const facts = await page.evaluate(() => {
              const cards = [...document.querySelectorAll<HTMLElement>('[data-seg], [data-ask-part="yours"]')];
              const edges = cards.map(each => {
                const style = getComputedStyle(each);
                return {
                  name: each.querySelector('h2')?.textContent ?? '',
                  left: style.borderLeftWidth,
                  right: style.borderRightWidth,
                  ground: style.backgroundColor,
                };
              });
              const first = document.querySelector('[data-answer], [data-ask-answer] button');
              const factsEl = document.querySelector('.fy-ask-need__facts');
              const labels = [...document.querySelectorAll('h2')].map(each => each.textContent ?? '');
              return {
                edges,
                labels,
                factsBeforeButton:
                  factsEl === null || first === null
                    ? null
                    : Boolean(factsEl.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING),
                firstCard: document
                  .querySelector('[data-ask-part="yours"], [data-seg], .fy-ask-need')
                  ?.getAttribute('data-ask-part'),
              };
            });
            expect(facts.edges.length, 'there are cards').toBeGreaterThan(0);
            for (const edge of facts.edges) {
              expect(edge.left, `${edge.name}: a border all round, no stripe`).toBe(edge.right);
              expect(edge.ground, `${edge.name}: its own ground`).not.toBe('rgba(0, 0, 0, 0)');
            }
            if (kind === 'permission' || kind === 'merge') {
              expect(facts.factsBeforeButton, 'the facts stand before the first button').toBe(true);
              expect(facts.labels, 'a program asks: never "What you wanted"').not.toContain('What you wanted');
            }
            if (kind === 'closed') expect(facts.labels[0] ?? '', 'Your answer is first').toBe('Your answer');
            expect(run.errors).toEqual([]);
          }));
});
