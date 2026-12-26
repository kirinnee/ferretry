/**
 * J4 (UI pass, 26 Dec 2026): WITH A MOUSE A TITLE IN THE LIST OF FERRETS KEEPS ITS ROOM. The row used to keep 52 px for the pin and the
 * ⋯ although they are drawn only on hover, and the folder took 55 px more. Now, in a real browser with a fine pointer over the
 * compact scene (Paint dark), with the list 240 px wide:
 *   - at rest the title line runs to the row's own end (within 12 px of the link's edge);
 *   - hovering the row draws the pin and the ⋯ over the end of the title and the title does NOT move or change width; so does Tab to it;
 *   - the folder is not drawn where the title would be cut by it (the whole folder is in the row's tooltip), at 240, 200 and 170 px.
 * Touch is unchanged (its own rules; `mobile-pages.visual.test.ts` covers the phone's list).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: '../integration/app/fixtures/compact-list-scene.tsx',
  from: import.meta.dir,
  shots: 'LOOK_PAGES',
});

describe('the ferret list keeps the title its room with a mouse (J4)', () => {
  it('the title line runs to the row end at rest; hover and focus draw the buttons over it without a jump; a cutting folder goes', () =>
    scene.open({ width: 1280, scheme: 'dark' }, async (page, run) => {
      const rowsOf = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[data-sbar-session]')].map(link => {
            const line = link.closest('.fy-sbar__line') as Element;
            const name = link.querySelector('.fy-sbar__name') as HTMLElement;
            const title = link.querySelector('.fy-sbar__title') as HTMLElement;
            const dir = link.querySelector('[data-sbar-dir]') as HTMLElement | null;
            const box = (node: Element) => {
              const r = node.getBoundingClientRect();
              return { left: r.left, right: r.right, width: r.width };
            };
            const more = line.querySelector('.fy-sbar__more');
            const pin = line.querySelector('.fy-sbar__pin');
            return {
              id: link.getAttribute('data-sbar-session'),
              link: box(link),
              title: box(title),
              name: box(name),
              cut: name.scrollWidth > name.clientWidth + 1,
              dirShown: dir !== null && getComputedStyle(dir).display !== 'none',
              pinOpacity: pin === null ? null : Number(getComputedStyle(pin).opacity),
              moreOpacity: more === null ? null : Number(getComputedStyle(more).opacity),
              pin: pin === null ? null : box(pin),
              more: more === null ? null : box(more),
            };
          }),
        );

      for (const width of [240, 200, 170]) {
        await run.goto(`/?theme=watercolour-dark&style=paint&width=${width}px`);
        await page.waitForSelector('[data-sbar-session]');
        await settled(page);
        const rest = await rowsOf();
        process.stdout.write(
          `J4 ${width}px rest: ${JSON.stringify(rest.map(r => ({ id: r.id, titleWidth: Math.round(r.title.width), room: Math.round(r.link.right - r.title.right), nameWidth: Math.round(r.name.width), cut: r.cut, dir: r.dirShown })))}\n`,
        );
        for (const row of rest) {
          expect(
            row.link.right - row.title.right,
            `${width}px ${row.id}: the title line ends ${Math.round(row.link.right - row.title.right)} px before the row's end (12 wanted at most)`,
          ).toBeLessThanOrEqual(12);
          expect(
            row.cut && row.dirShown,
            `${width}px ${row.id}: a folder is drawn although the title is cut (the folder must go)`,
          ).toBe(false);
          if (row.pinOpacity !== null) expect(row.pinOpacity, `${row.id}: the pin is not drawn at rest`).toBe(0);
          if (row.moreOpacity !== null) expect(row.moreOpacity, `${row.id}: the ⋯ is not drawn at rest`).toBe(0);
        }
        if (width !== 240) continue;

        // Hover: the title does not move or change width, the buttons are drawn over its end.
        const before = rest.find(r => r.id === 'f-4');
        await page.locator('[data-sbar-session="f-4"]').hover();
        await settled(page);
        const hovered = (await rowsOf()).find(r => r.id === 'f-4');
        expect(hovered?.title.width, 'hover: the title line keeps its width').toBeCloseTo(before?.title.width ?? 0, 0);
        expect(hovered?.name.width, 'hover: the name keeps its width').toBeCloseTo(before?.name.width ?? 0, 0);
        expect(hovered?.moreOpacity, 'hover draws the ⋯').toBe(1);
        expect(hovered?.more?.right ?? 1e9, 'the ⋯ lies inside the row').toBeLessThanOrEqual(
          (hovered?.link.right ?? 0) + 1,
        );
        expect(hovered?.more?.left ?? 0, 'the ⋯ lies over the end of the title').toBeLessThan(
          hovered?.title.right ?? 0,
        );
        await run.shot(page, '1280-list-hover');

        // Keyboard focus draws them too.
        await page.mouse.move(2, 700);
        await page.locator('[data-sbar-session="f-2"]').focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await settled(page);
        const focused = (await rowsOf()).find(r => r.id === 'f-2');
        expect(focused?.moreOpacity, 'keyboard focus draws the ⋯').toBe(1);
        await run.shot(page, '1280-list-focus');
      }
      expect(run.errors).toEqual([]);
    }));
});
