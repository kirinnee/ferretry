/** The chosen agenda item uses the real Asks panel: new rules first, five old ones folded, on a phone and a wide page. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { settled, visualScene } from '../support/browser/index.ts';
import { ruleRows } from '../support/browser/rule-rows.ts';

setDefaultTimeout(24_000);
const scene = visualScene({
  entry: new URL('./fixtures/rules-item-scene.tsx', import.meta.url).pathname,
  shots: 'RULES_ITEM',
});

describe('rules on one item', () => {
  it('should show the shared boxes, keep long words whole, fold old rules, and retain Change and Remove after yes at 390 and 1280', async () => {
    await Promise.all(
      [390, 1280].map(async width => {
        await scene.open({ width, height: 844, mode: 'light' }, async (page, run) => {
          await run.goto('/d/ws/agenda/zoe/A1');
          await page.waitForSelector('[data-slot="agenda.item-notes"] [data-ferret-rules]');
          const rules = page.locator('[data-slot="agenda.item-notes"] [data-ferret-rules]');
          const overlaps = () =>
            rules.evaluate(root =>
              [...root.querySelectorAll('[data-rule]')].flatMap(box => {
                const about = [...box.querySelectorAll('[data-rule-about] > *')];
                const acts = [...box.querySelectorAll('[data-rule-acts] button')];
                return about.flatMap(label =>
                  acts
                    .filter(button => {
                      const a = label.getBoundingClientRect();
                      const b = button.getBoundingClientRect();
                      return (
                        a.width > 0 &&
                        a.height > 0 &&
                        b.width > 0 &&
                        b.height > 0 &&
                        a.left < b.right &&
                        b.left < a.right &&
                        a.top < b.bottom &&
                        b.top < a.bottom
                      );
                    })
                    .map(button => `${box.getAttribute('data-rule')}: ${label.textContent} / ${button.textContent}`),
                );
              }),
            );
          await settled(page, { within: 15_000 });
          should(await rules.locator('[data-rules-waiting] [data-rule]').count()).equal(3);
          should(await rules.locator('details[open]').count()).equal(0);
          should(await rules.locator('summary').textContent()).containEql('5 already in force');
          const geometry = await rules.evaluate(root => ({
            over: [...root.querySelectorAll<HTMLElement>('[data-rule]')].some(
              box => box.scrollWidth > box.clientWidth + 1,
            ),
            page: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
            cut: [...root.querySelectorAll<HTMLElement>('[data-rule-words]')].some(
              words => getComputedStyle(words).textOverflow === 'ellipsis',
            ),
          }));
          should(geometry).deepEqual({ over: false, page: false, cut: false });
          await rules.locator('[data-rules-waiting] h3').scrollIntoViewIfNeeded();
          await run.shot(page, `rules-item-${String(width)}-waiting`);
          await rules.locator('summary').click();
          should(await rules.locator('[data-rules-in-force] h3').count()).equal(0);
          should(await overlaps()).deepEqual([]);
          should({ width, ...(await rules.evaluate(ruleRows)) }).deepEqual({ width, above: [], misaligned: [] });
          await settled(page, { within: 15_000 });
          await run.shot(page, `rules-item-${String(width)}-old-open`);
          const row = rules.locator('[data-rule="R7"]');
          await row.getByRole('button', { name: 'Approve', exact: true }).click();
          await rules.locator('[data-rules-in-force] [data-rule="R7"]').waitFor();
          const old = rules.locator('[data-rules-in-force] [data-rule="R7"]');
          should(await old.getByRole('button', { name: 'Approve', exact: true }).count()).equal(0);
          should(await old.getByRole('button', { name: 'Change', exact: true }).count()).equal(1);
          should(await old.getByRole('button', { name: 'Remove', exact: true }).count()).equal(1);
          should(await overlaps()).deepEqual([]);
          should({ width, ...(await rules.evaluate(ruleRows)) }).deepEqual({ width, above: [], misaligned: [] });
          await old.scrollIntoViewIfNeeded();
          await settled(page, { within: 15_000 });
          await run.shot(page, `rules-item-${String(width)}-approved`);
          // As long as a rule may be: the box grows with the words, to a limit, and Save stays whole on the screen.
          await old.getByRole('button', { name: 'Change', exact: true }).click();
          const field = old.locator('textarea');
          const short = await field.evaluate(box => box.clientHeight);
          await field.fill('Write plain words and say first what matters. '.repeat(44).slice(0, 2000).trim());
          const long = await field.evaluate(box => box.clientHeight);
          should(long).be.above(short + 100);
          should(long).be.belowOrEqual(Math.ceil(844 * 0.4));
          await settled(page, { within: 15_000 });
          should(await old.getByRole('button', { name: 'Save', exact: true }).isEnabled()).equal(true);
          const saveStyle = await old.getByRole('button', { name: 'Save', exact: true }).evaluate(button => ({
            opacity: getComputedStyle(button).opacity,
            disabled: button.hasAttribute('disabled'),
            animations: button.getAnimations().filter(animation => animation.playState === 'running').length,
          }));
          should(saveStyle).deepEqual({ opacity: '1', disabled: false, animations: 0 });
          const whole = await old.locator('form button').evaluateAll(buttons =>
            buttons.map(button => {
              const box = button.getBoundingClientRect();
              const top = document.elementFromPoint(box.left + box.width / 2, box.bottom - 2);
              return box.top >= 0 && box.bottom <= window.innerHeight && top !== null && button.contains(top);
            }),
          );
          await run.shot(page, `rules-item-${String(width)}-long-change`);
          should(whole).deepEqual([true, true]);
        });
      }),
    );
  });
});
