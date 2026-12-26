/** Round 3c, segment 8: the Board on a laptop with the page's own State filter on "all" (so Done is drawn), nothing hidden by CSS: the lanes from Spec to Done, each whole. */
import type { Piece } from './zz-site-r5-piece-kit.ts';

const note = (line: string): void => {
  (globalThis as { __siteNote?: (line: string) => void }).__siteNote?.(line);
};

export const ENTRY = 'fixtures/zz-site-r5-board-scene.tsx';

type Box = { x: number; y: number; width: number; height: number };
type Pg = Parameters<NonNullable<Piece['clip']>>[0];

/**
 * The lanes from Spec to Done only (the page's head stands at the page's left, above New and Discovery): 12 px of air above and under them.
 * On the left and the right the air is the app's own 6 px gap between two lanes: a wider air would show the edge of the lane beyond it.
 */
const lanesClip = async (page: Pg, _box: Box) => {
  const r = await page.evaluate(() => {
    const n = (value: number): number => Math.round(value * 10) / 10;
    const lanes = [...document.querySelectorAll('.fy-board-lane')].map(lane => {
      const b = lane.getBoundingClientRect();
      const name = (lane.querySelector('.fy-board-lane__name')?.textContent ?? '').trim();
      const cards = [...lane.querySelectorAll('.fy-board-card')].map(card => {
        const summary = card.querySelector('.fy-board-card__summary');
        const meta = card.querySelector('.fy-board-card__meta');
        return {
          text: card.textContent ?? '',
          summaryCut: summary === null ? false : summary.scrollWidth > summary.clientWidth + 1,
          meta: meta === null ? '' : (meta.textContent ?? ''),
        };
      });
      return { name, left: n(b.left), right: n(b.right), top: n(b.top), bottom: n(b.bottom), width: n(b.width), cards };
    });
    const kanban = document.querySelector('.fy-board-kanban');
    const text = document.querySelector('.fy-board')?.textContent ?? '';
    const spec = lanes.find(lane => lane.name === 'Spec');
    const done = lanes.find(lane => lane.name === 'Doing');
    return {
      lanes,
      specLeft: spec?.left ?? null,
      doneRight: done?.right ?? null,
      vw: document.documentElement.clientWidth,
      kanbanScroll: kanban === null ? null : `${String(kanban.scrollWidth)}/${String(kanban.clientWidth)}`,
      needsYou: /needs you/.test(text) ? 'YES' : 'no',
      projectRow: (document.querySelector('.fy-board-project')?.textContent ?? '').slice(0, 80),
      stateChip: (document.querySelector('[data-filter="state"]')?.textContent ?? '').slice(0, 60),
    };
  });
  if (r.specLeft === null || r.doneRight === null) throw new Error('no Spec or Doing lane');
  const shown = r.lanes.filter(lane => lane.left >= r.specLeft! - 0.5 && lane.right <= r.doneRight! + 0.5);
  const x = r.specLeft - 6;
  const right = r.doneRight + 6;
  const y = Math.min(...shown.map(lane => lane.top)) - 12;
  const bottom = Math.max(...shown.map(lane => lane.bottom)) + 12;
  note(
    `BOARDR5 vw ${String(r.vw)} kanban scroll/client ${String(r.kanbanScroll)} | lanes ${r.lanes.map(lane => `${lane.name}(${String(lane.cards.length)})@${String(lane.left)}-${String(lane.right)} w${String(lane.width)}`).join(' | ')} | shown ${shown.map(lane => lane.name).join(',')} | cards ${shown.flatMap(lane => lane.cards).map(card => `${card.summaryCut ? 'CUT ' : ''}"${card.text}" meta "${card.meta}"`).join(' || ')} | needs you: ${r.needsYou} | project "${r.projectRow}" | state "${r.stateChip}" | clip x ${String(x)} y ${String(y)} w ${String(right - x)} h ${String(bottom - y)}`,
  );
  return { x, y, width: right - x, height: bottom - y };
};

export const PIECES: readonly Piece[] = [
  {
    // The page's own default State (open): its closed lane is not drawn. The window is 2450, so each lane is 264 px and every card is whole,
    // with its sentence and its owner on one line. The picture is the three lanes Spec, Ready, Doing at the board's left, cut at the lane borders.
    name: 's8-board-r5-1280',
    query: 'phone=0&sentences=1',
    selector: '.fy-board',
    widths: [1280],
    viewportWidth: 2450,
    height: 500,
    clip: lanesClip,
  },
  {
    // The spare: the same three lanes in a window of 2150 (lanes of about 232 px).
    name: 's8-board-r5-1280-narrow',
    query: 'phone=0&sentences=1',
    selector: '.fy-board',
    widths: [1280],
    viewportWidth: 2150,
    height: 500,
    clip: lanesClip,
  },
];
