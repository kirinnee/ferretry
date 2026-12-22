/**
 * The Sankey of time in a real browser over invented data: a pack of six, one ferret, and a stress case of forty ferrets with long
 * names and thirty programs. Each is shot as the SECTION only: closed, open, one node picked, and at 390 the list and the diagram.
 * A reviewer cannot open a picture over 1,900 px on a side, so a section is shot at 1.5x at 1280 and 2x at 390, and a tall one is cut
 * in pieces (`-1`, `-2`). Set `FY_SANKEY_SHOTS_DIR` to keep `<scene>-<width>-<look>-<step>[-n].png`.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/sankey-scene.tsx', from: import.meta.dir, shots: 'SANKEY' });

const LOOKS = [
  { name: 'studio-light', query: 'theme=studio-light', scheme: 'light' as const },
  { name: 'studio-dark', query: 'theme=studio-dark', scheme: 'dark' as const },
  { name: 'paint-watercolour-light', query: 'look=paint-watercolour-light', scheme: 'light' as const },
  { name: 'paint-watercolour-dark', query: 'look=paint-watercolour-dark', scheme: 'dark' as const },
];
const WIDTHS = [390, 1280];
const SCENES = ['pack', 'one', 'stress'];
const SECTION = '[data-fold="sankey"]';
const MAX_SIDE_PX = 1_880;

/** In the list every bar of one depth is as wide as the others, and what is filled is the percent the row says (1 px of room). */
const barsAreTrue = () => {
  const widths = new Map<string, number[]>();
  const wrong: string[] = [];
  for (const item of document.querySelectorAll<HTMLElement>('[data-sankey-list] li')) {
    const track = item.querySelector<HTMLElement>('.fy-sk-track');
    const fill = item.querySelector<HTMLElement>('.fy-sk-fill');
    const said = /(\d+)%/.exec(item.querySelector('.fy-sk-figures')?.textContent ?? '');
    if (track === null || fill === null || said === null) continue;
    const room = track.getBoundingClientRect().width;
    const depth = item.dataset.depth ?? '';
    widths.set(depth, [...(widths.get(depth) ?? []), room]);
    const share = Math.max(1, Number(said[1]));
    if (Math.abs(fill.getBoundingClientRect().width - (room * share) / 100) > 1) wrong.push(`${depth}:${said[0]}`);
  }
  const uneven = [...widths].filter(([, all]) => Math.max(...all) - Math.min(...all) > 1).map(([depth]) => depth);
  return { rows: [...widths.values()].reduce((sum, all) => sum + all.length, 0), wrong, uneven };
};

describe('Time Sankey', () => {
  for (const name of SCENES)
    for (const width of WIDTHS)
      for (const look of LOOKS)
        it(`draws ${name} at ${String(width)} px (${look.name})`, () =>
          scene.open(
            { width, scheme: look.scheme },
            async (page, run) => {
              await run.goto(`/?${look.query}&scene=${name}`);
              const prefix = `${name}-${String(width)}-${look.name}`;
              const scale = width >= 1_000 ? 1.5 : 2;
              // the section's own box on the page, cut into pieces no taller than a reviewer can open; the window is made as tall as the
              // page first, so nothing below the first screen is left unpainted
              const measure = () =>
                page.locator(SECTION).evaluate(element => {
                  const rect = element.getBoundingClientRect();
                  return { x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height };
                });
              const shot = async (step: string): Promise<void> => {
                const size = page.viewportSize();
                let box = await measure();
                if (size !== null) {
                  await page.setViewportSize({
                    width: size.width,
                    height: Math.min(8_000, Math.ceil(box.y + box.height) + 16),
                  });
                  await settled(page);
                  box = await measure();
                }
                const piece = Math.floor(MAX_SIDE_PX / scale);
                // a sliver of a pixel is not a piece: the last one takes it
                const count = Math.max(1, Math.ceil((box.height - 2) / piece));
                for (let at = 0; at < count; at += 1) {
                  const top = at * piece;
                  await run.shot(page, `${prefix}-${step}${count > 1 ? `-${String(at + 1)}` : ''}`, {
                    clip: {
                      x: box.x,
                      y: box.y + top,
                      width: Math.min(box.width, MAX_SIDE_PX / scale),
                      height: at === count - 1 ? box.height - top : piece,
                    },
                  } as never);
                }
                if (size !== null) await page.setViewportSize(size);
              };
              await page.waitForSelector(SECTION);
              // closed: nothing is drawn
              expect(await page.locator('[data-sankey]').count()).toBe(0);
              await shot('closed');
              await page.locator(`${SECTION} [data-fold-toggle]`).click();
              await page.waitForSelector('[data-sankey]');
              await settled(page);
              expect(
                await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
              ).toBe(0);
              await shot('open');
              // the list: at 1280 it sits in a closed "As a list", opened here; every bar is as wide as its row's share says
              if (width >= 560) await page.locator('[data-sankey] details > summary').click();
              await settled(page);
              const bars = await page.evaluate(barsAreTrue);
              expect(bars.rows).toBeGreaterThan(0);
              expect(bars.wrong).toEqual([]);
              expect(bars.uneven).toEqual([]);
              if (width >= 560) {
                await shot('list');
                await page.locator('[data-sankey] details > summary').click();
              }
              if (width < 560) {
                await page.locator('[data-sankey] [data-segment="diagram"]').click();
                await settled(page);
                await shot('diagram');
              }
              // one node picked: its path stays, the rest fades, and a line says it in words
              await page.locator('[data-node] rect').first().click();
              await settled(page);
              expect(await page.locator('[data-faded]').count()).toBeGreaterThan(0);
              await shot('picked');
              expect(run.errors).toEqual([]);
            },
            { context: { deviceScaleFactor: width >= 1_000 ? 1.5 : 2 } },
          ));
});
