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

const KINDS = [
  'permission',
  'merge',
  'merge12',
  'closed-permission',
  'spec',
  'closed',
  'notice',
  'notice-todo',
  'said',
  'item-got-it',
  'item-choice',
  'item-form',
  'item-long',
] as const;

describe('a yes that can last, one of three items', () => {
  for (const [width, height] of [
    [390, 844],
    [1280, 900],
  ] as const)
    it(`shows all four answers at ${width} px without a scroll, No beside the plain yes`, () =>
      scene.open({ width, height, scheme: 'dark' }, async (page, run) => {
        // From the Inbox, where the item has the whole screen; over its ferret's chat it stands under the chat's head, and a row counts the answers below.
        await run.goto('/d/ws/agenda?asks=3&cards=gh-while');
        await page.locator('[data-ask="A1"] .fy-ask-row__open').first().click({ timeout: 60_000 });
        await page.waitForSelector('[data-answer]', { timeout: 60_000 });
        await page.waitForSelector('[data-ask-steps]', { timeout: 20_000 });
        await settled(page, { within: 30_000 });
        await run.shot(page, `gh-while-${width}`);
        const seen = await page.evaluate(() => ({
          answers: [...document.querySelectorAll<HTMLElement>('[data-answer]')].map(each => {
            const { top, bottom, height: tall } = each.getBoundingClientRect();
            return { label: each.querySelector('.fy-ask-choice__label')?.textContent ?? '', top, bottom, tall };
          }),
          box: document.querySelector('[data-ask-reply]')?.getBoundingClientRect().top ?? 0,
        }));
        expect(seen.answers.map(each => each.label)).toEqual(['Allow this command', 'No', 'For 1 hour', 'For today']);
        expect(seen.answers[1]?.top, 'No stands beside the plain yes').toBe(seen.answers[0]?.top ?? -1);
        for (const each of seen.answers) {
          expect(each.bottom, `${each.label} is above the message box`).toBeLessThanOrEqual(seen.box);
          expect(each.tall, `${each.label} is a finger high`).toBeGreaterThanOrEqual(width === 390 ? 44 : 32);
        }
        expect(run.errors).toEqual([]);
      }));
});

describe('the cards of an agenda item', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      for (const kind of KINDS)
        it(`${kind} at ${width} px, ${scheme}`, () =>
          scene.open({ width, height: 900, scheme }, async (page, run) => {
            await run.goto(`/d/ws/agenda/zoe/A1?asks=1&cards=${kind}`);
            // A notice draws an empty "Got it" frame before its words arrive: wait for its words.
            await page.waitForSelector(
              kind === 'notice' || kind === 'notice-todo'
                ? '[data-ask-part="about"]'
                : '[data-ask-part], [data-ask-answer]',
              {
                timeout: kind === 'notice' || kind === 'notice-todo' ? 20_000 : 60_000,
              },
            );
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
            // An item that asks nothing is its words alone, on the sheet: no card at all.
            if (kind === 'said' || kind === 'item-got-it')
              expect(
                await page.locator('[data-ask-part="now"], [data-ask-part="about"], [data-ask-part="where"]').count(),
                'its words',
              ).toBeGreaterThan(0);
            else expect(facts.edges.length, 'there are cards').toBeGreaterThan(0);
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
            if (kind === 'notice' || kind === 'notice-todo') {
              // This scene HAS a message box under the item: the notice's Got it stays on the box as today, and is not drawn a second time in the card.
              // (With no box it stands at the end of the first card: the unit row in ask-page.test.tsx.)
              const inCard = await page.evaluate(
                () => document.querySelector('[data-ask-part="about"] [data-got-it]') !== null,
              );
              expect(inCard, 'Got it is not in the card').toBe(false);
              const body = await page.evaluate(() => document.body.innerText);
              const todo = 'Sign in again on Settings, then press Got it.';
              expect(body.split(todo).length - 1, 'a notice with words of what to do says them once').toBe(
                kind === 'notice-todo' ? 1 : 0,
              );
              expect(
                await page.getByRole('button', { name: 'Got it' }).count(),
                'one Got it on the page, on the box',
              ).toBe(1);
            }
            if (kind === 'permission' || kind === 'merge' || kind === 'merge12') {
              expect(facts.factsBeforeButton, 'the facts stand before the first button').toBe(true);
              expect(facts.labels, 'a program asks: never "What you wanted"').not.toContain('What you wanted');
            }
            if (kind.startsWith('item-')) {
              // No ask, no card; never a form or a button inside a top card; the first answer on the first screen.
              const found = await page.evaluate(() => {
                const first = document.querySelector<HTMLElement>(
                  '.fy-ask-answers input, .fy-ask-answers textarea, .fy-ask-answers [data-answer], .fy-ask-answers button',
                );
                const box = first?.getBoundingClientRect();
                return {
                  there: first !== null,
                  inCard: first?.closest('[data-seg]') !== null && first !== null,
                  top: box?.top ?? null,
                  view: window.innerHeight,
                  needCard: document.querySelector('[data-seg="need"]') !== null,
                  cardWords: [...document.querySelectorAll<HTMLElement>('[data-seg]')].map(
                    each => each.innerText.length,
                  ),
                };
              });
              const look = await page.evaluate(() => {
                // The middle of the first line of the words, wherever their box begins.
                const middle = (element: Element | null): number => {
                  const words = document.createRange();
                  words.selectNodeContents(element ?? document.body);
                  const first = words.getClientRects()[0];
                  return first === undefined ? Number.NaN : first.top + first.height / 2;
                };
                const shown = (selector: string): HTMLElement[] =>
                  [...document.querySelectorAll<HTMLElement>(selector)].filter(
                    each => each.getClientRects().length > 0,
                  );
                const clear = 'rgba(0, 0, 0, 0)';
                return {
                  off: shown('.fy-item-overview dt').map(label =>
                    Math.abs(middle(label) - middle(label.nextElementSibling?.querySelector('p') ?? null)),
                  ),
                  numbers: shown('.fy-ask-sheet *').filter(
                    each => each.childElementCount === 0 && each.textContent === '^A1',
                  ).length,
                  boxInBox: shown('.fy-item__answer .fy-cl__list').filter(
                    list => getComputedStyle(list.closest('.fy-item__answer') ?? list).backgroundColor !== clear,
                  ).length,
                  noMark: shown('.fy-ask-sheet .fy-cl__tick').filter(
                    tick => getComputedStyle(tick).borderTopColor === clear,
                  ).length,
                };
              });
              expect(look.off.length, 'the lines over the item').toBeGreaterThan(0);
              for (const off of look.off) expect(off, 'a label stands level with its words').toBeLessThanOrEqual(3);
              expect(look.numbers, 'the number of the item stands once').toBe(1);
              expect(look.boxInBox, 'the list of choices stands in no second box').toBe(0);
              expect(look.noMark, 'every choice of the form shows an empty ring or box').toBe(0);
              // A form stands in its own part; a choice's buttons and a Got it stand on the message box or in their own small frame.
              if (kind === 'item-form') expect(found.there, 'the questions are there, under the cards').toBe(true);
              expect(found.inCard, 'no field and no button inside a top card').toBe(false);
              if (kind === 'item-got-it')
                expect(found.needCard, 'an item that asks nothing has no need card').toBe(false);
              else expect(found.needCard, 'an item that asks has its card').toBe(true);
              if (kind === 'item-form')
                expect(found.top ?? 9999, 'the first answer is on the first screen').toBeLessThan(found.view);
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
            if (kind === 'said') {
              // The earlier answers stand under "History", folded under the content: its number is the talk's, and nothing is read until it is opened.
              const toggle = page.locator('[data-item-below-fold="history"] [data-item-below-toggle]');
              expect(((await toggle.textContent()) ?? '').replace(/\s+/gu, '')).toMatch(/^History[1-9]\d*$/u);
              expect(await toggle.getAttribute('aria-expanded')).toBe('false');
              expect(await page.locator('[data-item-talk]').count(), 'closed').toBe(0);
              expect(await toggle.evaluate(each => each.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
              await toggle.scrollIntoViewIfNeeded();
              await run.shot(page, `said-shut-${width}-${scheme}`);
              await toggle.click();
              await page.waitForSelector('[data-item-talk] [data-ask-part="yours"]', { timeout: 10_000 });
              expect(await page.locator('[data-item-talk] [data-ask-part="yours"]').count()).toBeGreaterThanOrEqual(2);
              // The press is seen to have done something: the first answer is in view, above the buttons and the message box.
              await page.waitForTimeout(400);
              const first = await page.evaluate(() => {
                const card = document.querySelector('[data-item-talk] [data-ask-part="yours"]');
                const box = card?.getBoundingClientRect();
                return box === undefined ? null : { top: box.top, height: box.height, view: window.innerHeight };
              });
              expect(first, 'the first earlier answer is there').not.toBeNull();
              expect(first?.top ?? -1, 'in view, not behind the box').toBeGreaterThanOrEqual(0);
              expect(first?.top ?? 9999, 'above the buttons and the box').toBeLessThan((first?.view ?? 0) * 0.85);
              await run.shot(page, `said-open-${width}-${scheme}`);
            }
          }));
});
