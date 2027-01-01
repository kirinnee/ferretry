/** A design's pages in a real browser: the list as a panel from the left where the view is narrow, a column where it is wide (`task test:realworld`). */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/design-pages-scene.tsx', from: import.meta.dir, shots: 'DESIGN' });
const VIEWS = [
  { name: '390', width: 390, query: '' },
  { name: 'panel-1280', width: 1280, query: '&panel=1' },
  { name: 'full-1280', width: 1280, query: '' },
] as const;

describe('a document of several pages', () => {
  it('reads, lists and searches its pages at every width', async () => {
    for (const view of VIEWS)
      for (const mode of ['light', 'dark'] as const)
        await scene.open({ width: view.width, scheme: mode }, async (page, run) => {
          const narrow = view.name !== 'full-1280';
          await run.goto(`/?theme=watercolour-${mode}&style=paint&open=when${view.query}`);
          await page.waitForSelector('.fy-work-doc__text .fy-hm h2');
          await settled(page);
          await run.shot(page, `page-${view.name}-${mode}`);
          if (narrow) {
            // The garden's page is short: a window as low as this one has a middle to stand in.
            await page.setViewportSize({ width: view.width, height: 480 });
            // In the middle of the text the row with the page's name stands at the top, and the count, the next page and the yes at the foot.
            const reading = page.locator('[data-reading]');
            await reading.evaluate(box => box.scrollTo({ top: (box.scrollHeight - box.clientHeight) / 2 }));
            await settled(page);
            const [bar, foot, room] = await Promise.all(
              ['.fy-work-doc__bar', '.fy-work-doc__actions', '[data-reading]'].map(async each =>
                page.locator(each).boundingBox(),
              ),
            );
            expect(Math.abs((bar?.y ?? -99) - (room?.y ?? 0)), 'the row stays at the top').toBeLessThan(2);
            const under = (room?.y ?? 0) + (room?.height ?? 0) - ((foot?.y ?? 0) + (foot?.height ?? 0));
            expect(Math.abs(under), 'the yes stays at the foot').toBeLessThan(2);
            for (const each of ['Approve version 3', 'Next page', /^You have read/u])
              expect(await page.locator('.fy-work-doc__actions').getByRole('button', { name: each }).isVisible()).toBe(
                true,
              );
            await run.shot(page, `middle-${view.name}-${mode}`);
            await reading.evaluate(box => box.scrollTo({ top: 0 }));
            await page.setViewportSize({ width: view.width, height: 844 });
          }
          if (!narrow) {
            // Wide, they stand on one line beside the version, and the text's own buttons lead to the next page.
            const [count, yes] = await Promise.all([
              page.locator('.fy-work-doc__actions .fy-read-count').boundingBox(),
              page.locator('.fy-work-doc__actions .fy-work-approve').boundingBox(),
            ]);
            expect((count?.x ?? 0) + (count?.width ?? 0), 'the count stands before the yes').toBeLessThanOrEqual(
              yes?.x ?? 0,
            );
            expect(await page.locator('.fy-work-doc__next').isVisible()).toBe(false);
            expect(await page.locator('[data-step="Next"]').isVisible()).toBe(true);
          }
          // The reader's own drawing holds every sign of an approved text, with its links to other pages as links.
          await page.waitForSelector('[data-shown-whole="page"]');
          expect(await page.locator('[data-doc-page="when"] a.fy-page-link').count()).toBe(2);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          const list = narrow ? page.locator('[role="dialog"]') : page.locator('nav.fy-work-doc__pages');
          expect(await page.locator('nav.fy-work-doc__pages').isVisible()).toBe(!narrow);
          const menu = page.locator('.fy-work-doc__menu');
          if (narrow) {
            const box = await menu.boundingBox();
            expect([box?.width, box?.height]).toEqual([44, 44]);
            await menu.click();
            await settled(page);
            const [panel, reading] = await Promise.all([
              list.boundingBox(),
              page.locator('[data-reading]').boundingBox(),
            ]);
            expect(panel?.x, 'the panel stands at the left edge of the view').toBe(reading?.x ?? -1);
            expect((panel?.width ?? 0) < (reading?.width ?? 0)).toBe(true);
            await run.shot(page, `list-${view.name}-${mode}`);
          }
          await list.locator('input').fill('LIKELY');
          await list.locator('.fy-doc-hit').first().waitFor();
          await run.shot(page, `search-${view.name}-${mode}`);
          await list.locator('input').fill('snow');
          await list.getByText('Nothing here says “snow”.').waitFor();
          await run.shot(page, `search-none-${view.name}-${mode}`);
          await list.locator('input').fill('two forecasts');
          await list.getByText('1 place').waitFor();
          await list.locator('.fy-doc-hit').first().click();
          await page.waitForSelector('[data-doc-page="rain"] .fy-hm h2');
          await settled(page);
          expect(await page.locator('[role="dialog"]').count()).toBe(0);
          await run.shot(page, `found-${view.name}-${mode}`);
          // Back to the page before, then the link in its text: it opens the page at the heading it names.
          await page.getByRole('button', { name: 'Back to When it waters' }).click();
          await page.locator('[data-doc-page="when"] a.fy-page-link', { hasText: 'Rain' }).click();
          const heading = page.locator('[data-doc-page="rain"] h2', { hasText: 'How we know' });
          await heading.waitFor();
          await settled(page);
          const top = (await heading.boundingBox())?.y ?? -1;
          expect(top >= 0 && top < 844, `the heading is on screen, at ${top}`).toBe(true);
          expect(run.errors).toEqual([]);
        });
  });

  it('marks the parts that changed since the page was read, and shows before and after', async () => {
    for (const view of VIEWS)
      for (const mode of ['light', 'dark'] as const)
        await scene.open({ width: view.width, scheme: mode }, async (page, run) => {
          await run.goto(`/?theme=watercolour-${mode}&style=paint&open=when&was=1${view.query}`);
          await page.waitForSelector('.fy-work-doc__text .fy-hm h2');
          await settled(page);
          // The last two parts changed, so one line runs from the first of them to the end of the text.
          const line = page.locator('.fy-work-doc__changed');
          expect(await line.count()).toBe(1);
          const [mark, from, text, foot] = await Promise.all([
            line.boundingBox(),
            page.locator('.fy-work-doc__text h2', { hasText: 'Why before sunrise' }).boundingBox(),
            page.locator('.fy-work-doc__text').boundingBox(),
            page.locator('[data-changes-line]').boundingBox(),
          ]);
          expect(Math.abs((mark?.y ?? 0) - (from?.y ?? 99))).toBeLessThan(2);
          expect((mark?.x ?? 0) + (mark?.width ?? 0), 'beside the text, never on it').toBeLessThan(text?.x ?? 0);
          expect((mark?.y ?? 0) + (mark?.height ?? 0)).toBeLessThanOrEqual((foot?.y ?? 0) + 1);
          await run.shot(page, `changed-${view.name}-${mode}`);
          await page.locator('[data-changes-line]').click();
          await page.getByText('It is quiet then.').waitFor();
          await settled(page);
          await run.shot(page, `before-after-${view.name}-${mode}`);
          expect(run.errors).toEqual([]);
        });
  });

  it('has its comments at the words: beside the page where it is wide, behind their number where it is narrow', async () => {
    for (const view of VIEWS)
      for (const mode of ['light', 'dark'] as const)
        await scene.open({ width: view.width, scheme: mode }, async (page, run) => {
          const narrow = view.name !== 'full-1280';
          await run.goto(`/?theme=watercolour-${mode}&style=paint&open=when&comments=1${view.query}`);
          await page.waitForSelector('.fy-work-doc__text .fy-hm h2');
          await settled(page);
          expect(await page.locator('[data-comment-mark]').count()).toBe(4);
          const [mark, words, reading] = await Promise.all([
            page.locator('[data-comment-mark="2"] .fy-doc-mark__number').boundingBox(),
            page.locator('.fy-work-doc__text p', { hasText: 'dry again by noon' }).boundingBox(),
            page.locator('[data-reading]').boundingBox(),
          ]);
          expect([mark?.width, mark?.height]).toEqual([22, 22]);
          const middle = (mark?.y ?? 0) + (mark?.height ?? 0) / 2;
          expect(middle > (words?.y ?? 9999) && middle < (words?.y ?? 0) + (words?.height ?? 0)).toBe(true);
          expect(mark?.x ?? 0, 'beside the words, never on them').toBeGreaterThanOrEqual(
            (words?.x ?? 9999) + (words?.width ?? 0),
          );
          expect((mark?.x ?? 9999) + 22, 'whole on the screen').toBeLessThanOrEqual(
            (reading?.x ?? 0) + (reading?.width ?? 0),
          );
          const sideways = await page.locator('[data-reading]').evaluate(box => box.scrollWidth - box.clientWidth);
          expect(sideways, 'nothing to push sideways').toBe(0);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          expect(await page.locator('.fy-work-doc__beside').isVisible()).toBe(!narrow);
          await run.shot(page, `comments-${view.name}-${mode}`);
          await page.locator('[data-comment-mark="1"]').click();
          if (narrow) {
            await page.locator('[role="dialog"] [data-comment="1"]').waitFor();
            await settled(page);
            await run.shot(page, `comment-open-${view.name}-${mode}`);
            await page.keyboard.press('Escape');
            await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
          }
          // Words marked by hand, then Comment: the box names them.
          await page.locator('.fy-work-doc__text strong').first().selectText();
          await page.locator('[data-comment-add]').click();
          await page.locator('.fy-doc-comment__box textarea').fill('Say it shorter.');
          expect(await page.locator('[role="dialog"] .fy-doc-comment__quote').textContent()).toBe(
            'Each bed is watered once a day, before sunrise, and only when it is dry.',
          );
          await settled(page);
          await run.shot(page, `comment-write-${view.name}-${mode}`);
          await page.getByRole('button', { name: 'Keep' }).click();
          await page.getByRole('button', { name: 'Send 2 comments' }).waitFor();
          expect(await page.locator('[data-comment-mark]').count()).toBe(5);
          expect(run.errors).toEqual([]);
        });
  });

  it('has its comments at the words in a design of one page too', async () => {
    for (const view of VIEWS)
      await scene.open({ width: view.width, scheme: 'light' }, async (page, run) => {
        await run.goto(`/?theme=watercolour-light&style=paint&open=when&single=1&comments=1${view.query}`);
        await page.waitForSelector('.fy-work-doc__text .fy-hm h2');
        await settled(page);
        expect(await page.locator('nav.fy-work-doc__pages, .fy-work-doc__bar').count()).toBe(0);
        const [mark, words] = await Promise.all([
          page.locator('[data-comment-mark="2"] .fy-doc-mark__number').boundingBox(),
          page.locator('.fy-work-doc__text p', { hasText: 'dry again by noon' }).boundingBox(),
        ]);
        const middle = (mark?.y ?? 0) + (mark?.height ?? 0) / 2;
        expect(middle > (words?.y ?? 9999) && middle < (words?.y ?? 0) + (words?.height ?? 0)).toBe(true);
        expect(mark?.x ?? 0).toBeGreaterThanOrEqual((words?.x ?? 9999) + (words?.width ?? 0));
        await run.shot(page, `one-page-${view.name}`);
        expect(run.errors).toEqual([]);
      });
  });

  it('has its version and its title on one line; in a narrow view a title that does not fit gives way', async () => {
    for (const [width, title] of [
      [732, 'visible'],
      [390, 'hidden'],
    ] as const)
      await scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light&open=when');
        await page.waitForSelector('.fy-work-doc__text .fy-hm h2');
        await settled(page);
        const seen = await page.evaluate(() => {
          const box = (what: string): DOMRect => (document.querySelector(what) as HTMLElement).getBoundingClientRect();
          const middle = (what: string): number => box(what).y + box(what).height / 2;
          return {
            title: getComputedStyle(document.querySelector('.fy-work-doc__title') as HTMLElement).visibility,
            apart: Math.round(Math.abs(middle('.fy-work-state .kt-badge') - middle('.fy-work-doc__title'))),
          };
        });
        expect(seen.title, `at ${String(width)}`).toBe(title);
        expect(seen.apart, 'px between the middles of the two').toBeLessThanOrEqual(4);
      });
  });

  it('keeps 640px for its text: until then the list of pages is behind the menu button, and comments stay beside the text before the list does', async () => {
    // The fixture leaves 32px of the window beside the document.
    for (const [width, more, list, comments] of [
      [879, '', false, false],
      [880, '', true, false],
      [1000, '&comments=1', false, true],
      [1170, '&comments=1', true, true],
    ] as const)
      await scene.open({ width: width + 32, scheme: 'light' }, async (page, run) => {
        await run.goto(`/?theme=studio-light&open=when${more}`);
        await page.waitForSelector('.fy-work-doc__text .fy-hm h2');
        await settled(page);
        const seen = await page.evaluate(() => {
          const shown = (what: string): DOMRect | undefined =>
            [...document.querySelectorAll(what)]
              .find(each => each.getClientRects().length > 0)
              ?.getBoundingClientRect();
          return {
            list: shown('nav.fy-work-doc__pages') !== undefined,
            menu: shown('.fy-work-doc__menu') !== undefined,
            comments: shown('.fy-work-doc__beside') !== undefined,
            text: Math.round(shown('.fy-work-doc__text')?.width ?? 0),
            side: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        expect(seen, `at ${String(width)}${more}`).toMatchObject({ list, menu: !list, comments, side: 0 });
        if (more === '') expect(seen.text, `the text at ${String(width)}`).toBeGreaterThanOrEqual(640);
        expect(run.errors).toEqual([]);
      });
  });
});
