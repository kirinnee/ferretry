/**
 * THE WAY INTO A FERRET'S RULES, in a real browser over the REAL app: under an open item two panels of one ferret stand on the page (the chat's
 * and the item's own box), and closing the item must leave "Rules (1)" in the ferret's Options; on a phone the small menu of one rule is
 * drawn at the body with the sheet, so Change can be pressed and opens its field.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

describe('the rules of a ferret', () => {
  it('at 390: in an open item Rules (1), the rule’s "…" and Change work; after the item is closed Options still has Rules (1)', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&rules=1&from=chat&chat=zoe&theme=studio-light');
      await page.waitForSelector('.fy-ask-head [data-ask-more]');
      await settled(page, { within: 30_000 });
      await page.locator('.fy-ask-head [data-ask-more]').click();
      await page.getByRole('menuitem', { name: 'Rules (1)' }).click();
      await page.waitForSelector('[data-rules-list] [data-rule]');
      // The rule's own "…" is drawn at the body: it can be seen AND pressed.
      await page.locator('[data-rules-list] [data-rule-more]').first().click();
      await page.getByRole('menuitem', { name: /^Change / }).click();
      const field = page.locator('[data-rules-list] textarea');
      await field.waitFor({ state: 'visible' });
      expect(await field.count(), 'Change opens the field').toBe(1);
      await run.shot(page, 'rules-390-change');
      // Close the sheet (Cancel the change first), then the item.
      await page.getByRole('button', { name: 'Cancel' }).first().click();
      await page.keyboard.press('Escape');
      await page.locator('.fy-ask-head [data-ask-close]').click();
      await settled(page, { within: 30_000 });
      await run.shot(page, 'rules-390-closed');
      const options = page.getByRole('button', { name: 'Options' }).first();
      await options.waitFor({ state: 'visible', timeout: 30_000 });
      await options.click();
      const found = await page.locator('[data-modes-section="rules"]').getByText('Rules (1)').count();
      expect(found, 'Options still has Rules (1) after the item was closed').toBe(1);
      await run.shot(page, 'rules-390-options');
    });
  });
});
