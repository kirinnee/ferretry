/** The chosen agenda item uses the real Asks panel: new rules first, five old ones folded, on a phone and a wide page. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { settled, visualScene } from '../support/browser/index.ts';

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
          await run.shot(page, `rules-item-${String(width)}-old-open`);
          const row = rules.locator('[data-rule="R7"]');
          await row.getByRole('button', { name: 'Approve', exact: true }).click();
          await rules.locator('[data-rules-in-force] [data-rule="R7"]').waitFor();
          const old = rules.locator('[data-rules-in-force] [data-rule="R7"]');
          should(await old.getByRole('button', { name: 'Approve', exact: true }).count()).equal(0);
          should(await old.getByRole('button', { name: 'Change', exact: true }).count()).equal(1);
          should(await old.getByRole('button', { name: 'Remove', exact: true }).count()).equal(1);
          await old.scrollIntoViewIfNeeded();
          await run.shot(page, `rules-item-${String(width)}-approved`);
        });
      }),
    );
  });
});
