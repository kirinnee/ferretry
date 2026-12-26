/**
 * THE ONE INBOX WITHOUT AN AGENDA, and the Agenda switch thrown while the page is open, in a real browser over the REAL app and its real plugin halves
 * (`fixtures/mobile-scene.tsx`, one fake machine, every word made up): with the Agenda off the Inbox is Asks' plain list under the same name; switched off
 * and on again with no reload the page changes by itself, the menu keeps ONE Inbox entry and the entry leads to the page that is there.
 * With `FY_INBOXOFF_SHOTS_DIR` set the pictures are kept (390 and 1280, Studio and Paint, light and dark).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);

const scene = visualScene({ entry: 'fixtures/mobile-scene.tsx', from: import.meta.dir, shots: 'INBOXOFF' });
const WITH_AGENDA = '[data-asks-page]';
const WITHOUT_AGENDA = '[data-waiting-on-you]';

describe('the one inbox without an Agenda', () => {
  for (const width of [390, 1280]) {
    for (const [look, mode, query] of [
      ['studio', 'light', 'theme=studio-light'],
      ['studio', 'dark', 'theme=studio-dark'],
      ['paint', 'light', 'theme=watercolour-light&style=paint'],
      ['paint', 'dark', 'theme=watercolour-dark&style=paint'],
    ] as const) {
      it(`is the plain list under the name Inbox, at ${width} ${look} ${mode}`, () =>
        scene.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/d/ws/agenda?agenda=off&${query}`);
          await page.waitForSelector(WITHOUT_AGENDA, { timeout: 60_000 });
          expect(await page.locator(WITH_AGENDA).count()).toBe(0);
          expect((await page.locator(`${WITHOUT_AGENDA} h1`).first().innerText()).trim()).toBe('Inbox');
          expect(await page.locator(WITHOUT_AGENDA).innerText(), 'nothing on it speaks of an agenda').not.toContain(
            'Agenda',
          );
          await settled(page);
          await run.shot(page, `off-${look}-${width}-${mode}`);
          expect(run.errors).toEqual([]);
        }));
    }
  }

  it('follows the switch on -> off -> on with no reload: the page changes, the menu keeps one Inbox entry', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      const goInApp = async (path: string) => {
        await page.evaluate(target => {
          window.history.pushState({}, '', target);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }, path);
        await page.waitForTimeout(800);
      };
      /** Where the menu's one Inbox entry leads, read from the ferret list with the drawer open. */
      const entry = async (): Promise<string | null> => {
        await goInApp('/d/ws/ferrets');
        await page.click('button[aria-label="Menu"]');
        await page.waitForSelector('nav[data-nav="dock"] .fy-nav__item');
        const items = page.locator('nav[data-nav="dock"] .fy-nav__item', { hasText: 'Inbox' });
        expect(await items.count(), 'one Inbox entry, never two').toBe(1);
        const href = await items.first().evaluate(node => (node.closest('a') ?? node).getAttribute('href'));
        await page.keyboard.press('Escape');
        return href;
      };
      const waitEntry = async (ending: RegExp): Promise<string | null> => {
        let href = await entry();
        for (let tries = 0; tries < 10 && !ending.test(href ?? ''); tries += 1) {
          await page.waitForTimeout(500);
          href = await entry();
        }
        return href;
      };
      await run.goto('/d/ws/agenda?theme=studio-light');
      await page.waitForSelector(WITH_AGENDA, { timeout: 60_000 });
      await settled(page);
      await run.shot(page, 'switch-1-on-390');
      await page.evaluate(() => {
        (window as unknown as { __noReload: boolean }).__noReload = true;
      });

      // The Inbox page is OPEN when the Agenda is switched off: it becomes the plain list by itself.
      await page.evaluate(() => (window as unknown as { __switchAgenda: (on: boolean) => void }).__switchAgenda(false));
      await page.waitForSelector(WITHOUT_AGENDA, { timeout: 30_000 });
      expect(await page.locator(WITH_AGENDA).count()).toBe(0);
      await settled(page);
      await run.shot(page, 'switch-2-off-390');
      expect(await waitEntry(/\/inbox$/u), 'the one entry leads to the page without an Agenda').toMatch(/\/inbox$/u);

      await page.evaluate(() => (window as unknown as { __switchAgenda: (on: boolean) => void }).__switchAgenda(true));
      expect(await waitEntry(/\/agenda$/u), "the one entry leads to the Agenda's Inbox again").toMatch(/\/agenda$/u);
      await goInApp('/d/ws/agenda');
      await page.waitForSelector(WITH_AGENDA, { timeout: 30_000 });
      expect(await page.locator(WITHOUT_AGENDA).count()).toBe(0);
      await settled(page);
      await run.shot(page, 'switch-3-on-again-390');
      expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
      expect(run.errors).toEqual([]);
    }));
});
