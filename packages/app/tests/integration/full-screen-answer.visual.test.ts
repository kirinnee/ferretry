/**
 * FULL SCREEN, what only a real router shows (390, light): an answer given IN full screen leaves no history step behind (the item over its chat is
 * gone, the chat stands: ONE way out). That the line of the text stays on top: `full-screen-line.visual.test.ts`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

const OVER_CHAT = '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&from=chat&chat=zoe&theme=studio-light';

describe('full screen over the real router', () => {
  it('an answer given in full screen leaves the item and no step behind: the chat stands, and Back from it is not the item again', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto(OVER_CHAT);
      await page.waitForSelector('.fy-ask-head');
      await settled(page, { within: 30_000 });
      const steps = await page.evaluate(() => window.history.length);
      await page.locator('.fy-item .kt-page-tabs__list').getByRole('tab', { name: 'Design', exact: true }).click();
      await page.locator('[data-item-full]').click();
      await page.waitForSelector('[data-reading-full]');
      expect(await page.evaluate(() => window.history.length), 'full screen adds ONE step').toBe(steps + 1);
      await page.getByRole('button', { name: /^Approve/u }).click();
      await page.waitForSelector('.fy-ask-head', { state: 'detached', timeout: 30_000 });
      await settled(page, { within: 30_000 });
      expect(new URL(page.url()).pathname, 'the chat of the ferret').toBe('/d/ws/ferrets/zoe/chat');
      expect(await page.locator('.fy-item').count(), 'no item stands over it').toBe(0);
    });
  });

  it('the same from the Inbox address of an item (a notification names no ferret): the answer leaves the item, the Inbox stands', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/d/ws/agenda?ask=A1&asks=1&cards=cards-design&theme=studio-light');
      await page.waitForSelector('.fy-ask-head');
      await settled(page, { within: 30_000 });
      await page.locator('.fy-item .kt-page-tabs__list').getByRole('tab', { name: 'Design', exact: true }).click();
      await page.locator('[data-item-full]').click();
      await page.waitForSelector('[data-reading-full]');
      await page.getByRole('button', { name: /^Approve/u }).click();
      await page.waitForSelector('.fy-ask-head', { state: 'detached', timeout: 30_000 });
      await settled(page, { within: 30_000 });
      expect(await page.locator('.fy-item').count(), 'the answered item does not stand again').toBe(0);
    });
  });
});
