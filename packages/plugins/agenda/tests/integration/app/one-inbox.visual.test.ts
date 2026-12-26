/**
 * THE ONE INBOX, both ways Requests can stand apart from the agenda items: two tabs (Agenda, Requests), or the first group of one list.
 * The Topics and the Log are no places of this page. With `FY_INBOX_SHOTS_DIR` set the scene is also photographed (390 and 1280, light and dark).
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'INBOX' });

describe('the one inbox', () => {
  for (const width of [390, 1280]) {
    for (const mode of ['light', 'dark']) {
      it(`two tabs, Agenda and Requests, at ${width} ${mode}`, () =>
        scene.open({ width, scheme: mode as 'light' | 'dark' }, async (page, run) => {
          await run.goto(`/?theme=studio-${mode}&place=inbox`);
          await page.waitForSelector('[data-places-nav]');
          const tabs = await page.$$eval('[data-places-nav] [data-place]', nodes =>
            nodes.map(node => node.textContent?.replace(/\d+\+?$/u, '').trim()),
          );
          expect(tabs).toEqual(['Agenda', 'Requests']);
          await settled(page);
          await run.shot(page, `tabs-agenda-${width}-${mode}`);
          await page.click('[data-place="requests"]');
          await page.waitForSelector('[data-place-body="requests"]');
          await settled(page);
          await run.shot(page, `tabs-requests-${width}-${mode}`);
          expect(run.errors).toEqual([]);
        }));
      it(`requests as the first group of the list at ${width} ${mode}`, () =>
        scene.open({ width, scheme: mode as 'light' | 'dark' }, async (page, run) => {
          await run.goto(`/?theme=studio-${mode}&place=inbox&requests=group`);
          await page.waitForSelector('[data-place-group="requests"]');
          expect(await page.$('[data-places-nav]')).toBeNull();
          expect(await page.textContent('.fy-asks__title')).toBe('Inbox');
          await settled(page);
          await run.shot(page, `group-${width}-${mode}`);
          expect(run.errors).toEqual([]);
        }));
    }
  }
  it('an old address of the Topics or the Log is the Inbox', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      for (const place of ['topics', 'log']) {
        await run.goto(`/?theme=studio-light&place=${place}`);
        await page.waitForSelector('[data-current-place="inbox"]');
      }
      expect(run.errors).toEqual([]);
    }));
});
