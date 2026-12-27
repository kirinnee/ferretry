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

// A notice has no scene yet on this fake machine (its page waits for a read the fake daemon does not answer): drawn by the unit rows until it has.
const KINDS = ['permission', 'merge', 'merge12', 'closed-permission', 'spec', 'closed'] as const;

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
            if (kind === 'merge12') {
              // Twelve lines of facts before Approve: none of it folded or cut.
              const cut = await page.evaluate(() => {
                const el = document.querySelector<HTMLElement>('.fy-ask-need__facts');
                return el === null ? null : el.scrollHeight > el.clientHeight + 1;
              });
              expect(cut, 'the facts are not cut').toBe(false);
              expect(await page.locator('.fy-ask-need__facts').innerText()).toContain('Line 12');
            }
            if (kind === 'permission' || kind === 'merge' || kind === 'merge12') {
              expect(facts.factsBeforeButton, 'the facts stand before the first button').toBe(true);
              expect(facts.labels, 'a program asks: never "What you wanted"').not.toContain('What you wanted');
            }
            if (kind === 'closed' || kind === 'closed-permission') {
              const order = await page.evaluate(() => {
                const mine = document.querySelector('[data-ask-part="yours"]');
                const other = [...document.querySelectorAll('[data-seg]')];
                return {
                  there: mine !== null,
                  name: mine?.querySelector('h2')?.textContent ?? '',
                  before: other.every(each =>
                    Boolean((mine?.compareDocumentPosition(each) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING),
                  ),
                };
              });
              expect(order.there, 'the card Your answer is there').toBe(true);
              expect(order.name).toBe('Your answer');
              expect(order.before, 'it stands before every other card').toBe(true);
            }
            const air = await page.evaluate(() => {
              const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
              const firstCard = document.querySelector<HTMLElement>('[data-seg], .fy-your-answer');
              const gaps = [...document.querySelectorAll<HTMLElement>('.fy-ask-part[data-seg]')].map(card => {
                const label = card.querySelector<HTMLElement>('.fy-ask-part__label');
                const body = card.querySelector<HTMLElement>('.fy-ask-part__prose, .fy-ask-need__body');
                const first = body?.firstElementChild as HTMLElement | null | undefined;
                return {
                  name: label?.textContent ?? '',
                  nameToBody:
                    label && body ? body.getBoundingClientRect().top - label.getBoundingClientRect().bottom : 0,
                  insideTop: body && first ? first.getBoundingClientRect().top - body.getBoundingClientRect().top : 0,
                };
              });
              const after = document.querySelector<HTMLElement>('[data-agenda-after]');
              const context = document.querySelector<HTMLElement>(
                '[data-ask-part="background"] p, [data-ask-part="about"] p',
              );
              return {
                top:
                  sheet && firstCard ? firstCard.getBoundingClientRect().top - sheet.getBoundingClientRect().top : null,
                gaps,
                afterColour: after ? getComputedStyle(after).color : null,
                wordsColour: context ? getComputedStyle(context).color : null,
              };
            });
            if (air.top !== null)
              expect(air.top, 'air before the first card: 18 px (22 wide)').toBeGreaterThanOrEqual(
                width === 390 ? 18 : 22,
              );
            if (width === 390)
              for (const gap of air.gaps) {
                expect(gap.nameToBody, `${gap.name}: one gap between name and words`).toBeLessThanOrEqual(9);
                expect(gap.insideTop, `${gap.name}: the first paragraph brings no margin`).toBeLessThanOrEqual(1);
              }
            if (air.afterColour !== null && air.wordsColour !== null)
              expect(air.afterColour, 'what happens after is in the colour of the words').toBe(air.wordsColour);
            expect(run.errors).toEqual([]);
          }));
});
