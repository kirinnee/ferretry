/**
 * What a card looks like and how a reader leaves it, in a real browser. Its spec on a phone is Durian hypermedia: a table, a proved
 * reference that is a real address, a terminal part and a fence that stays code. And its way back goes to where it was opened.
 */
import { describe, expect, it } from 'bun:test';
import { PROJECT } from '../../unit/app/board-support.ts';

type Page = Parameters<Parameters<ReturnType<typeof visualScene>['open']>[1]>[0];
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/work-prose-scene.tsx', from: import.meta.dir });

describe('Work text drawn by Durian hypermedia (phone)', () => {
  it('draws a task spec with a table, a reference and a fence, and a modified click on the reference is the browser’s own', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&scene=task');
      await page.waitForSelector('[data-section="brief"] .fy-hm table');
      const doc = page.locator('[data-section="brief"]');
      expect(await doc.innerText()).toContain('Misses');
      expect(await doc.locator('[data-dh-part="terminal"]').count()).toBe(1);
      expect(await doc.locator('[data-dh-part="fy-render"] pre').count(), 'the fence stays code').toBe(1);
      const reference = doc.locator('a[data-fy-reference]').first();
      expect(await reference.getAttribute('href')).toBe('/d/scene-machine/board/F4');
      const prevented = await reference.evaluate(link => {
        const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
        link.dispatchEvent(event);
        return event.defaultPrevented;
      });
      expect(prevented, 'a modified click is never taken').toBe(false);
      await settled(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(run.errors).toEqual([]);
    }));
});

/** The pages a card with its own address is opened from. */
const OPENERS = [
  ['a project’s Board tab', `/d/garden/projects/${PROJECT}`],
  ['a topic', '/d/garden/topic/A7'],
  ['a text that names it', '/d/garden/talk'],
] as const;
const CHAT = '/d/garden/ferrets/ferret-1/chat';
const at = (page: Page): string => new URL(page.url()).pathname;
const openCard = async (page: Page): Promise<void> => {
  await page.locator('a[href$="/F1"]').first().click();
  await page.waitForSelector('.fy-board-detail__title');
};
const press = async (page: Page): Promise<void> => await page.locator('.fy-board-detail__close').click();
/** The card has gone and the reader stands on `path`, with the card's link there again. */
const standsOn = async (page: Page, path: string): Promise<void> => {
  await page.waitForSelector('.fy-board-detail', { state: 'detached' });
  expect(at(page)).toBe(path);
  await page.waitForSelector('a[href$="/F1"]');
};

for (const width of [390, 1280]) {
  describe(`the way back from a card (${width})`, () => {
    for (const [name, path] of OPENERS)
      it(`opened from ${name}: its button and the browser’s Back both go there, also after a reload`, () =>
        scene.open({ width, scheme: 'light' }, async (page, run) => {
          await run.goto(path);
          await openCard(page);
          expect(at(page)).not.toBe(path);
          await press(page);
          await standsOn(page, path);
          await openCard(page);
          await page.goBack();
          await standsOn(page, path);
          await openCard(page);
          await page.reload();
          await page.waitForSelector('.fy-board-detail__title');
          await press(page);
          await standsOn(page, path);
          expect(run.errors).toEqual([]);
        }));

    it('opened from a ferret’s Tasks: its button and the browser’s Back both leave the reader on those Tasks', () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        // Safari has no CloseWatcher: Back is a history step there. (Chrome’s own close request is not something a test can send.)
        await page.addInitScript(() => Reflect.deleteProperty(window, 'CloseWatcher'));
        await run.goto('/d/garden/talk');
        await run.goto(CHAT);
        await openCard(page);
        await press(page);
        await standsOn(page, CHAT);
        await openCard(page);
        await page.goBack();
        await standsOn(page, CHAT);
        expect(run.errors).toEqual([]);
      }));

    it('opened cold by a link, the present or the former address: the Board', () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        for (const link of ['/d/garden/task/F1', '/d/garden/card/F1', '/d/garden/board/F1']) {
          await run.goto(link);
          await page.waitForSelector('.fy-board-detail__title');
          await press(page);
          await standsOn(page, '/d/garden/board');
        }
        expect(run.errors).toEqual([]);
      }));
  });
}
