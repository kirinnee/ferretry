import { describe, expect, it } from 'bun:test';
import { ancestorsOf, membersOf, type PackNode, treeOf, treeWithAbove } from '../../../../app/lib/pack-model.ts';
import {
  belowOf,
  FIT_MIN_SCALE,
  INDENT,
  CHIP_H,
  CHIP_W,
  pathTo,
  viewRevealing,
  cardInView,
  COL_GAP,
  holdCard,
  keepInView,
  viewFollowing,
  fitView,
  openView,
  READ_SCALE,
  layoutTree,
  neighbourColumn,
  steadyOrder,
  MAX_SCALE,
  MIN_SCALE,
  CARD_H,
  CARD_W,
  PAD,
  panBy,
  zoomAt,
} from '../../../../app/features/pack-tree/tree-layout.ts';
import { abovePack, bigPack, mockupPack } from '../../support/pack-fixtures.ts';

/** The whole tree, every card open, unless an open set is named. */
/** Where the rail leaves a card, from its left edge. */
const RAIL_X = 24;

const layoutOf = (table = mockupPack(), limit?: number, open?: ReadonlySet<string>, width = 900) => {
  const tree = treeOf(membersOf(table));
  return layoutTree(tree.root, tree.nodes, open ?? new Set(tree.nodes.keys()), limit, tree.root, width);
};

describe('layoutTree', () => {
  it('stands the helpers in columns by the canvas width, "you are here" centred over them, a branch below its card', () => {
    const closed = layoutOf(mockupPack(), undefined, new Set());
    const open = layoutOf();
    for (const laid of [closed, open]) {
      const at = new Map(laid.nodes.map(node => [node.id, node]));
      expect(laid.columns).toBe(2);
      expect(at.get('f-tobi')?.x).toBe(PAD);
      expect(at.get('f-odo')?.x).toBe(PAD + CARD_W + COL_GAP);
      expect(at.get('f-mara')?.x).toBe(PAD + (CARD_W + COL_GAP) / 2);
      expect(at.get('f-odo')?.y).toBe(at.get('f-tobi')?.y);
      expect(laid.width).toBe(PAD * 2 + 2 * CARD_W + COL_GAP);
    }
    // Open: tobi's branch hangs below it, stepped in by INDENT per level and ending at the SAME right edge as its column.
    const at = new Map(open.nodes.map(node => [node.id, node]));
    const tobi = at.get('f-tobi') as { x: number; y: number; w: number; h: number };
    const ines = at.get('f-ines') as { x: number; y: number; w: number };
    const wren = at.get('f-wren') as { x: number; y: number; w: number };
    expect(ines.x).toBe(tobi.x + INDENT);
    expect(wren.x).toBe(tobi.x + INDENT);
    expect(ines.x + ines.w).toBe(tobi.x + tobi.w);
    expect(wren.x + wren.w).toBe(tobi.x + tobi.w);
    expect(ines.y).toBeGreaterThan(tobi.y + tobi.h);
    expect(wren.y).toBeGreaterThan(ines.y);
  });
  it('opening a branch moves nothing beside or above it, and never changes the number of columns', () => {
    const closed = layoutOf(mockupPack(), undefined, new Set());
    const open = layoutOf();
    for (const before of closed.nodes) {
      const after = open.nodes.find(node => node.id === before.id);
      expect([after?.x, after?.y]).toEqual([before.x, before.y]);
    }
    expect(open.height).toBeGreaterThan(closed.height);
    // Rows under an opened one are pushed down, none moves up or sideways.
    const big = treeOf(membersOf(bigPack(30, 0)));
    const rows = (opened: ReadonlySet<string>) => layoutTree(big.root, big.nodes, opened, undefined, big.root, 900);
    const shut = rows(new Set());
    const one = rows(new Set(['f-lead0']));
    expect(one.columns).toBe(shut.columns);
    for (const node of shut.nodes) {
      const after = one.nodes.find(candidate => candidate.id === node.id) as { x: number; y: number };
      expect(after.x).toBe(node.x);
      expect(after.y).toBeGreaterThanOrEqual(node.y);
    }
    const lead3 = (laid: typeof shut) => laid.nodes.find(node => node.id === 'f-lead3') as { y: number };
    expect(lead3(one).y).toBeGreaterThan(lead3(shut).y);
  });
  it('wraps more helpers than columns into rows, with a trunk down the left margin and a rail per row', () => {
    const big = treeOf(membersOf(bigPack(30, 0)));
    const laid = layoutTree(big.root, big.nodes, new Set(), undefined, big.root, 900);
    expect(laid.columns).toBe(3);
    const heads = laid.nodes.filter(node => node.col !== undefined);
    expect(heads.map(node => [node.col, node.row])).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    const fromHere = laid.rails.filter(rail => rail.from === 'f-mara').map(rail => rail.d);
    // one stub + rail for the first row, one rail for the second, one trunk.
    expect(fromHere).toHaveLength(3);
    expect(fromHere.some(d => /^M8 [\d.]+V[\d.]+$/u.test(d))).toBe(true);
    expect(laid.links.filter(link => link.from === 'f-mara')).toHaveLength(6);
    // The second row's rail stands clear of the +N hanging under the first row's cards (24 px button, 2 px under the card).
    const lead0 = laid.nodes.find(node => node.id === 'f-lead0') as { y: number; h: number };
    const lead3 = laid.nodes.find(node => node.id === 'f-lead3') as { y: number };
    const second = /^M[\d.]+ ([\d.]+)H/u.exec(
      fromHere.find(d => d.startsWith('M16') || (/^M\d+ [\d.]+H/u.test(d) && !d.includes('V'))) ?? '',
    );
    const railY = Number(second?.[1]);
    // 12 px between the foot of the button and the rail.
    expect(railY).toBeGreaterThanOrEqual(lead0.y + lead0.h + 26 + 12);
    expect(railY).toBeLessThan(lead3.y);
    expect(laid.links[0]?.d).toMatch(/^M[\d.]+ [\d.]+V[\d.]+$/u);
  });
  it('is the phone’s folder form for one column: a rail 24 px in from each parent, and a tick into each child', () => {
    const laid = layoutOf(mockupPack(), undefined, undefined, 390);
    expect(laid.columns).toBe(1);
    expect(laid.links).toHaveLength(laid.nodes.length - 1);
    expect(laid.rails.map(rail => rail.from).sort()).toEqual(['f-mara', 'f-tobi']);
    const mara = laid.nodes.find(node => node.id === 'f-mara') as { x: number; w: number };
    // The one column is as wide as the canvas allows, up to 320 px (with its margins), not the grid's 256.
    expect(layoutOf(mockupPack(), undefined, undefined, 390).nodes.find(node => node.id === 'f-mara')?.w).toBe(320);
    expect(layoutOf(mockupPack(), undefined, undefined, 300).nodes.find(node => node.id === 'f-mara')?.w).toBe(268);
    expect(layoutOf(mockupPack(), undefined, undefined, 200).nodes.find(node => node.id === 'f-mara')?.w).toBe(CARD_W);
    expect(mara.w).toBe(320);
    expect(laid.rails.find(rail => rail.from === 'f-mara')?.d).toContain(`M${mara.x + RAIL_X} `);
  });
  it('draws at most the limit, breadth first, so no child is drawn without its parent', () => {
    const big = layoutOf(bigPack(60, 300), 150);
    expect(big.nodes).toHaveLength(150);
    const drawn = new Set(big.nodes.map(node => node.id));
    for (const link of big.links) expect(drawn.has(link.from) && drawn.has(link.to)).toBe(true);
    expect(layoutOf(mockupPack(), 2).nodes.map(node => node.id)).toEqual(['f-mara', 'f-tobi']);
  });
  it('lays out 361 members in one pass', () => {
    expect(layoutOf(bigPack(60, 300)).nodes).toHaveLength(361);
  });
  it('is empty for no root, an unknown root, or a lone root', () => {
    expect(layoutTree(undefined, new Map(), new Set()).nodes).toEqual([]);
    expect(layoutTree('x', new Map(), new Set()).width).toBe(0);
    const lone = layoutOf({ ...mockupPack(), rows: [] });
    expect(lone.nodes).toHaveLength(1);
    expect(lone.links).toEqual([]);
  });
  it('skips a listed child that is not a node', () => {
    const tree = treeOf(membersOf(mockupPack()));
    const nodes = new Map(tree.nodes);
    nodes.set('f-mara', { ...(nodes.get('f-mara') as PackNode), children: ['ghost', 'f-tobi'] });
    expect(layoutTree('f-mara', nodes, new Set(nodes.keys())).nodes.map(node => node.id)).toContain('f-tobi');
  });
});

describe('the view', () => {
  const layout = layoutOf();
  it('fits the whole tree, centred, and never above life size', () => {
    expect(fitView(layout, { width: 4_000, height: 4_000 }).scale).toBe(1);
    const small = fitView(layout, { width: layout.width * 0.8, height: 4_000 });
    expect(small.scale).toBeCloseTo(0.8, 2);
    expect(fitView(layout, { width: 0, height: 0 })).toEqual({ x: 0, y: 0, scale: 1 });
    expect(
      fitView({ nodes: [], links: [], rails: [], width: 0, height: 0, columns: 1, cut: 0 }, { width: 100, height: 100 })
        .scale,
    ).toBe(1);
    const tall = fitView(layoutOf(bigPack(60, 300)), { width: 700, height: 300 });
    expect(tall.scale).toBeGreaterThanOrEqual(MIN_SCALE);
    expect(tall.scale).toBeLessThan(READ_SCALE);
  });
  it('opens a small tree whole, and a big one at a readable size with the lead in view', () => {
    const viewport = { width: 1_040, height: 520 };
    expect(openView(layout, viewport, 'f-mara')).toEqual(fitView(layout, viewport));
    const big = layoutOf(bigPack(60, 300));
    const opened = openView(big, viewport, 'f-mara');
    expect(opened.scale).toBe(READ_SCALE);
    const lead = big.nodes.find(node => node.id === 'f-mara') as { x: number; y: number };
    const top = opened.y + lead.y * opened.scale;
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + CARD_H * opened.scale).toBeLessThanOrEqual(viewport.height);
    expect(opened.x + lead.x * opened.scale).toBeGreaterThanOrEqual(0);
    // No lead named: from the top.
    expect(openView(big, viewport, undefined).y).toBe(0);
  });
  it('zooms about a point, keeping the layout under it still', () => {
    const view = { x: 10, y: 20, scale: 1 };
    const zoomed = zoomAt(view, { x: 110, y: 120 }, 1.5);
    expect(zoomed.scale).toBe(1.5);
    expect(110 - zoomed.x).toBeCloseTo((110 - view.x) * 1.5, 5);
    expect(zoomAt(view, { x: 0, y: 0 }, 100).scale).toBe(MAX_SCALE);
    expect(zoomAt(view, { x: 0, y: 0 }, 0.0001).scale).toBe(MIN_SCALE);
  });
  it('pans by a delta', () => {
    expect(panBy({ x: 1, y: 2, scale: 0.5 }, 3, 4)).toEqual({ x: 4, y: 6, scale: 0.5 });
  });
});

describe('opening: the top, the whole width in sight', () => {
  const wideTree = (helpers: number, above: number, width: number) => {
    const table = mockupPack();
    const kids = Array.from({ length: helpers }, (_, index) => ({
      ...table.rows[0],
      id: `f-h${index}`,
      name: `h${index}`,
      parent: 'f-mara',
    })) as typeof table.rows;
    const chain = Array.from({ length: above }, (_, index) => ({
      ...table.rows[0],
      id: `f-up${index}`,
      name: `up${index}`,
      depth: 0,
      parent: index === 0 ? undefined : `f-up${index - 1}`,
    })) as ReturnType<typeof ancestorsOf>;
    const tree = treeWithAbove(chain, membersOf({ ...table, rows: kids }));
    return layoutTree(tree.root, tree.nodes, new Set(['f-mara']), undefined, tree.here, width);
  };
  for (const helpers of [1, 4, 7, 20])
    for (const above of [0, 1, 2]) {
      it(`on a 884 px canvas, ${helpers} helpers and ${above} above: from the top, nothing cut at a side`, () => {
        const laid = wideTree(helpers, above, 884);
        const opened = openView(laid, { width: 884, height: 600 }, 'f-mara');
        expect(opened.y).toBeGreaterThanOrEqual(0);
        expect(laid.width).toBeLessThanOrEqual(884);
        for (const node of laid.nodes) {
          expect(opened.x + node.x * opened.scale).toBeGreaterThanOrEqual(0);
          expect(opened.x + (node.x + node.w) * opened.scale).toBeLessThanOrEqual(884);
        }
      });
    }
  it('has 3 columns at 884 px and 4 at 1248 px, whatever the helpers have open', () => {
    expect(wideTree(20, 1, 884).columns).toBe(3);
    expect(wideTree(20, 1, 1_248).columns).toBe(4);
  });
});

describe('folding', () => {
  const tree = treeOf(membersOf(mockupPack()));
  const ids = (open: string[]) => layoutTree(tree.root, tree.nodes, new Set(open)).nodes.map(node => node.id);
  it('draws the children of open cards only, in tree order', () => {
    expect(ids([])).toEqual(['f-mara']);
    expect(ids(['f-mara'])).toEqual(['f-mara', 'f-tobi', 'f-odo']);
    expect(ids(['f-mara', 'f-tobi'])).toEqual(['f-mara', 'f-tobi', 'f-ines', 'f-wren', 'f-odo']);
    // An open card below a folded one is not reached.
    expect(ids(['f-tobi'])).toEqual(['f-mara']);
  });
  it('keeps every card where it was when a branch opens (only later ones are pushed down), and never overlaps two in a column', () => {
    const folded = layoutTree(tree.root, tree.nodes, new Set(['f-mara']));
    const open = layoutTree(tree.root, tree.nodes, new Set(['f-mara', 'f-tobi']));
    const y = (laid: typeof folded, id: string) => laid.nodes.find(node => node.id === id)?.y ?? Number.NaN;
    expect(y(open, 'f-tobi')).toBe(y(folded, 'f-tobi'));
    expect(y(open, 'f-mara')).toBe(y(folded, 'f-mara'));
    // odo stood level with the second row and is pushed below tobi's new children.
    expect(y(open, 'f-odo')).toBeGreaterThan(y(folded, 'f-odo'));
    expect(open.height).toBeGreaterThan(folded.height);
    for (const a of open.nodes)
      for (const b of open.nodes)
        if (a.id < b.id && a.depth === b.depth) expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(CARD_H);
  });
  it('counts everyone below a card, not only the next level, and whether one of them needs you', () => {
    const below = belowOf(tree.nodes);
    expect(below.get('f-mara')).toEqual({ below: 4, needsYou: true });
    expect(below.get('f-tobi')).toEqual({ below: 2, needsYou: true });
    expect(below.get('f-ines')).toEqual({ below: 0, needsYou: false });
    expect(below.get('f-odo')).toEqual({ below: 0, needsYou: false });
  });
  it('survives a cycle and a missing child when counting', () => {
    const nodes = new Map(tree.nodes);
    nodes.set('f-ines', { ...(nodes.get('f-ines') as PackNode), children: ['f-mara', 'ghost'] });
    const below = belowOf(nodes);
    expect(below.has('f-mara')).toBe(true);
    expect(below.get('f-ines')?.below).toBeGreaterThanOrEqual(0);
  });
});

describe('a tree that cannot be lost', () => {
  const layout = layoutOf();
  const viewport = { width: 600, height: 400 };
  it('sees whether any card is in the window', () => {
    expect(cardInView(layout, { x: 0, y: 0, scale: 1 }, viewport)).toBe(true);
    expect(cardInView(layout, { x: -10_000, y: 0, scale: 1 }, viewport)).toBe(false);
    expect(cardInView(layout, { x: 0, y: 10_000, scale: 1 }, viewport)).toBe(false);
  });
  it('wants a real piece of a card in the window, not a pixel', () => {
    const single = layoutOf({ ...mockupPack(), rows: [] });
    const first = single.nodes[0] as { x: number; y: number };
    // 1 px of the first card in the window is not "in view"; 48 px is.
    expect(cardInView(single, { x: 1 - first.x - CARD_W, y: 0, scale: 1 }, viewport)).toBe(false);
    expect(cardInView(single, { x: 48 - first.x - CARD_W, y: 0, scale: 1 }, viewport)).toBe(true);
    expect(cardInView(single, { x: 0, y: 1 - first.y - CARD_H, scale: 1 }, { width: 100, height: 50 })).toBe(false);
  });
  it('makes a move that leaves a card, and refuses one that leaves none', () => {
    const from = { x: 0, y: 0, scale: 1 };
    expect(keepInView(from, { x: -100, y: -20, scale: 1 }, layout, viewport)).toEqual({ x: -100, y: -20, scale: 1 });
    expect(keepInView(from, { x: -50_000, y: 0, scale: 1 }, layout, viewport)).toEqual(from);
    expect(keepInView(from, { x: 0, y: 50_000, scale: 1 }, layout, viewport)).toEqual(from);
    // One axis may still be made when the other would lose every card.
    expect(keepInView(from, { x: -50_000, y: -30, scale: 1 }, layout, viewport)).toEqual({ x: 0, y: -30, scale: 1 });
    expect(keepInView(from, { x: -20, y: 50_000, scale: 1 }, layout, viewport)).toEqual({ x: -20, y: 0, scale: 1 });
    // No size yet, or nothing drawn: anything goes.
    expect(keepInView(from, { x: -50_000, y: 0, scale: 1 }, layout, { width: 0, height: 0 }).x).toBe(-50_000);
  });
  it('holds a card where it stood on the screen when the layout moves it', () => {
    const view = { x: 10, y: 20, scale: 2 };
    const held = holdCard(view, { x: 100, y: 50 }, { x: 100, y: 80 });
    expect(held.y + 80 * held.scale).toBe(view.y + 50 * view.scale);
    expect(held.x).toBe(view.x);
  });
  it('moves the view the least that shows a focused card whole, and not at all when it is already', () => {
    const at = (id: string) => layout.nodes.find(node => node.id === id) as { x: number; y: number };
    const far = { x: -2_000, y: 0, scale: 1 };
    const moved = viewFollowing(layout, far, viewport, 'f-tobi');
    expect(moved.x + at('f-tobi').x).toBeGreaterThanOrEqual(0);
    expect(moved.x + at('f-tobi').x + CARD_W).toBeLessThanOrEqual(viewport.width);
    const here = { x: 0, y: 0, scale: 1 };
    expect(viewFollowing(layout, here, viewport, 'f-mara')).toEqual(here);
    expect(viewFollowing(layout, here, viewport, 'ghost')).toBe(here);
    const down = viewFollowing(layout, { x: 0, y: -2_000, scale: 1 }, viewport, 'f-mara');
    expect(down.y + at('f-mara').y).toBeGreaterThanOrEqual(0);
    const tiny = viewFollowing(layout, here, { width: 100, height: 40 }, 'f-wren');
    expect(tiny.x + at('f-wren').x).toBeGreaterThanOrEqual(0);
  });
});

describe('the ferrets above, and what the limit cut', () => {
  const table = abovePack();
  const tree = treeWithAbove(ancestorsOf(table), membersOf(table));
  const laid = layoutTree(tree.root, tree.nodes, new Set([...tree.nodes.keys()]), undefined, tree.here);
  const at = (id: string) =>
    laid.nodes.find(node => node.id === id) as { x: number; y: number; w: number; h: number; chip: boolean };
  it('finds the way from the root to "you are here"', () => {
    expect(pathTo(tree.root, tree.here, tree.nodes)).toEqual(['f-ada', 'f-bea', 'f-mara']);
    expect(pathTo('f-mara', 'f-mara', tree.nodes)).toEqual(['f-mara']);
    expect(pathTo(tree.root, 'ghost', tree.nodes)).toEqual([]);
    expect(pathTo(undefined, 'f-mara', tree.nodes)).toEqual([]);
    expect(pathTo('ghost', 'f-mara', tree.nodes)).toEqual([]);
  });
  it('draws the ferrets above as small chips one under the other, over "you are here" as a card', () => {
    expect([at('f-ada').chip, at('f-bea').chip, at('f-mara').chip]).toEqual([true, true, false]);
    expect([at('f-ada').w, at('f-ada').h]).toEqual([CHIP_W, CHIP_H]);
    expect([at('f-mara').w, at('f-mara').h]).toEqual([CARD_W, CARD_H]);
    expect(at('f-ada').y + CHIP_H).toBeLessThan(at('f-bea').y);
    expect(at('f-bea').y + CHIP_H).toBeLessThan(at('f-mara').y);
    expect(at('f-ada').x).toBe(at('f-bea').x);
  });
  it('keeps "you are here" and the chain open whatever the open set says', () => {
    const closed = layoutTree(tree.root, tree.nodes, new Set(), undefined, tree.here);
    expect(closed.nodes.map(node => node.id)).toEqual(['f-ada', 'f-bea', 'f-mara', 'f-tobi', 'f-odo']);
  });
  it('says how many cards the limit left out, and none when it cut nothing or only folded branches hide some', () => {
    expect(layoutTree(tree.root, tree.nodes, new Set(tree.nodes.keys()), 4, tree.here).cut).toBe(3);
    expect(layoutTree(tree.root, tree.nodes, new Set(tree.nodes.keys()), undefined, tree.here).cut).toBe(0);
    expect(layoutTree(tree.root, tree.nodes, new Set(), 150, tree.here).cut).toBe(0);
  });
  it('opens with "you are here" at the top of the window, not in its middle', () => {
    const big = layoutTree(tree.root, tree.nodes, new Set(tree.nodes.keys()), undefined, tree.here);
    const opened = openView(big, { width: 300, height: 60 }, 'f-mara');
    expect(opened.y + at('f-mara').y * opened.scale).toBe(Math.round(16 * opened.scale));
  });
  it('after a branch opens shows its first child, and the pressed card too when both fit', () => {
    const wide = { width: 900, height: 400 };
    // From far to the right (the cards are off to the left) and from far to the left (off to the right): the card that was pressed and
    // its first child both end wholly inside, and the move is no bigger than that needs.
    for (const x of [-1_500, 600, -300]) {
      const shown = viewRevealing(laid, { x, y: 0, scale: 1 }, wide, 'f-tobi', 'f-mara');
      expect(shown.x + at('f-tobi').x + at('f-tobi').w).toBeLessThanOrEqual(wide.width);
      expect(shown.x + at('f-mara').x).toBeGreaterThanOrEqual(0);
    }
    const already = { x: 10, y: 0, scale: 1 };
    expect(viewRevealing(laid, already, { width: 2_000, height: 400 }, 'f-tobi', 'f-mara').x).toBe(10);
    const far = { x: -300, y: 0, scale: 1 };
    // Where both do not fit, the pressed card stays whole at the left edge.
    const phone = { width: 380, height: 600 };
    const only = viewRevealing(laid, { x: 0, y: 0, scale: 1 }, phone, 'f-tobi', 'f-mara');
    expect(only.x + at('f-mara').x).toBe(16);
    expect(only.x + at('f-mara').x + at('f-mara').w).toBeLessThanOrEqual(phone.width);
    expect(viewRevealing(laid, far, wide, 'ghost', 'f-mara')).toEqual(viewFollowing(laid, far, wide, 'ghost'));
  });
});

describe('the same tree drawn downwards, for a narrow canvas', () => {
  const tree = treeOf(membersOf(mockupPack()));
  const all = new Set(tree.nodes.keys());
  const down = layoutTree(tree.root, tree.nodes, all, undefined, undefined, 390);
  const at = (id: string) => down.nodes.find(node => node.id === id) as { x: number; y: number; w: number; h: number };
  it('puts every card under the one before it in tree order, a level stepping in by 32 px', () => {
    expect(down.nodes.map(node => node.id)).toEqual(['f-mara', 'f-tobi', 'f-ines', 'f-wren', 'f-odo']);
    const ys = down.nodes.map(node => node.y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    expect(at('f-tobi').y).toBe(at('f-mara').y + CARD_H + 28);
    expect(at('f-tobi').x).toBe(at('f-mara').x + INDENT);
    expect(at('f-ines').x).toBe(at('f-mara').x + 2 * INDENT);
    expect(at('f-odo').x).toBe(at('f-tobi').x);
    // Level 3 still fits a 390 px phone.
    expect(down.width).toBeLessThanOrEqual(390);
    expect(down.height).toBe(at('f-odo').y + CARD_H + 16);
  });
  it('runs a rail down the left of each parent, and a short tick with an arrow into each card', () => {
    expect(down.rails.map(rail => rail.from).sort()).toEqual(['f-mara', 'f-tobi']);
    expect(down.rails.find(rail => rail.from === 'f-mara')?.d).toMatch(/^M\d+ [\d.]+V[\d.]+$/u);
    expect(down.links).toHaveLength(4);
    const tick = down.links.find(link => link.to === 'f-tobi')?.d ?? '';
    expect(tick).toBe(`M${at('f-mara').x + RAIL_X} ${at('f-tobi').y + CARD_H / 2}H${at('f-tobi').x - 1}`);
  });
  it('shows the ferrets above as chips in the lines over "you are here", and respects the open set and the limit', () => {
    const table = abovePack();
    const above = treeWithAbove(ancestorsOf(table), membersOf(table));
    const laid = layoutTree(above.root, above.nodes, new Set(), 150, above.here, 390);
    expect(laid.nodes.map(node => [node.id, node.chip])).toEqual([
      ['f-ada', true],
      ['f-bea', true],
      ['f-mara', false],
      ['f-tobi', false],
      ['f-odo', false],
    ]);
    const chip = laid.nodes[0] as { y: number; h: number; w: number };
    expect([chip.h, chip.w]).toEqual([CHIP_H, CHIP_W]);
    // The ferrets above and "you are here" all stand at the left edge; the levels step in from "you are here".
    const x = (id: string) => (laid.nodes.find(node => node.id === id) as { x: number }).x;
    expect([x('f-ada'), x('f-bea'), x('f-mara'), x('f-tobi')]).toEqual([16, 16, 16, 16 + INDENT]);
    // ...and a chip's link is an arrow straight down into the next one, not a tick that points back over it.
    expect(laid.links.find(link => link.to === 'f-bea')?.d).toMatch(/^M\d+ [\d.]+V[\d.]+$/u);
    expect(layoutTree(above.root, above.nodes, new Set(above.nodes.keys()), 3, above.here, 390).cut).toBe(4);
    // A deep chain stops stepping in after three levels, so a card never leaves the phone's width for ever.
    const deep = Array.from({ length: 12 }, (_, index) => `d${index}`);
    const nodes = new Map(
      deep.map((id, index) => [
        id,
        { member: tree.nodes.get('f-mara')?.member as never, children: index < 11 ? [deep[index + 1] as string] : [] },
      ]),
    );
    const chain = layoutTree('d0', nodes, new Set(deep), undefined, undefined, 390);
    expect(Math.max(...chain.nodes.map(node => node.x))).toBe(16 + 3 * INDENT);
  });
  it('opens at the top when "you are here" and two cards more fit, else with "you are here" at the top', () => {
    const table = abovePack();
    const above = treeWithAbove(ancestorsOf(table), membersOf(table));
    const laid = layoutTree(above.root, above.nodes, new Set(above.nodes.keys()), undefined, above.here, 390);
    expect(openView(laid, { width: 390, height: 500 }, above.here)).toEqual({ x: 0, y: 0, scale: 1 });
    const short = openView(laid, { width: 390, height: 300 }, above.here);
    const here = laid.nodes.find(node => node.id === above.here) as { y: number };
    expect(short.y).toBe(-(here.y - 16));
    expect(openView(laid, { width: 390, height: 300 }, undefined).y).toBe(0);
  });
});

describe('the node that folds the waiting ferrets, and Fit all at a readable size', () => {
  const tree = treeOf(membersOf(mockupPack()));
  const nodes = new Map(tree.nodes);
  const odo = nodes.get('f-odo') as PackNode;
  nodes.set('f-mara', {
    ...(nodes.get('f-mara') as PackNode),
    children: [...(nodes.get('f-mara') as PackNode).children, 'more:f-mara'],
  });
  nodes.set('more:f-mara', { member: odo.member, children: [], more: { count: 6, word: 'waiting', parent: 'f-mara' } });
  const all = new Set(nodes.keys());
  it('places it as the LAST child, as a small node, in the brothers’ column', () => {
    for (const width of [390, 900]) {
      const laid = layoutTree('f-mara', nodes, all, undefined, 'f-mara', width);
      const ids = laid.nodes.map(node => node.id);
      const more = laid.nodes.find(node => node.id === 'more:f-mara') as {
        more: boolean;
        chip: boolean;
        w: number;
        h: number;
        x: number;
      };
      expect(ids[ids.length - 1]).toBe('more:f-mara');
      expect([more.more, more.chip, more.w, more.h]).toEqual([true, false, CHIP_W, CHIP_H]);
      const tobi = laid.nodes.find(node => node.id === 'f-tobi') as { x: number; y: number };
      // On the phone it stands in the brothers' column; in the grid it is the next one's head, in the same row.
      if (width === 390) expect(more.x).toBe(tobi.x);
      else expect(more.x).toBeGreaterThan(tobi.x);
      expect(laid.links.some(link => link.from === 'f-mara' && link.to === 'more:f-mara')).toBe(true);
    }
  });
  it('counts what it hides for its parent, and never as one that needs you', () => {
    const below = belowOf(nodes);
    // mara: tobi, ines, wren, odo and the six hidden ones.
    expect(below.get('f-mara')?.below).toBe(4 + 6);
    expect(below.get('more:f-mara')).toEqual({ below: 0, needsYou: false });
    const quiet = new Map(nodes);
    quiet.set('f-tobi', { ...(quiet.get('f-tobi') as PackNode), children: [] });
    expect(belowOf(quiet).get('f-mara')?.needsYou).toBe(false);
  });
  it('adds nothing for an open one: the ferrets it folded are real nodes and count themselves', () => {
    const open = new Map(nodes);
    open.set('more:f-mara', {
      member: odo.member,
      children: [],
      more: { count: 6, word: 'waiting', parent: 'f-mara', open: true },
    });
    expect(belowOf(open).get('f-mara')?.below).toBe(4);
  });
  it('stops Fit all at a size where names still read, and shows the TOP of the tree', () => {
    const big = layoutOf(bigPack(60, 300));
    const viewport = { width: 500, height: 300 };
    const fitted = fitView(big, viewport);
    expect(fitted.scale).toBe(FIT_MIN_SCALE);
    expect(fitted.y).toBe(0);
    expect(fitted.x).toBe(0);
    // A tree that fits at that size or larger is still shown whole and centred.
    const small = layoutOf();
    const room = { width: small.width * 0.8, height: 4_000 };
    expect(fitView(small, room).scale).toBeCloseTo(0.8, 2);
  });
});

describe('the grid of helpers under "you are here"', () => {
  const tree = treeOf(membersOf(mockupPack()));
  const grid = (width: number) => layoutTree(tree.root, tree.nodes, new Set(), undefined, tree.root, width);
  it('has as many columns as fit the width, never fewer or more for what is open', () => {
    expect(grid(390).columns).toBe(1);
    expect(grid(900).columns).toBe(2);
    const opened = layoutTree(tree.root, tree.nodes, new Set(tree.nodes.keys()), undefined, tree.root, 900);
    expect(opened.columns).toBe(2);
  });
  it('finds the neighbour column of the same row for the arrow keys, and nothing at the ends', () => {
    const big = treeOf(membersOf(bigPack(30, 0)));
    const laid = layoutTree(big.root, big.nodes, new Set(), undefined, big.root, 900);
    const heads = laid.nodes.filter(node => node.col !== undefined).map(node => node.id);
    const [first, second, third, fourth] = heads;
    expect(heads).toHaveLength(6);
    expect(neighbourColumn(laid, first as string, 1)).toBe(second as string);
    expect(neighbourColumn(laid, second as string, -1)).toBe(first as string);
    expect(neighbourColumn(laid, first as string, -1)).toBeUndefined();
    expect(neighbourColumn(laid, third as string, 1)).toBeUndefined();
    // The next row starts again at the first column.
    expect(neighbourColumn(laid, fourth as string, -1)).toBeUndefined();
    expect(neighbourColumn(laid, big.root as string, 1)).toBeUndefined();
    expect(neighbourColumn(laid, 'nobody', 1)).toBeUndefined();
  });
});

describe('the order that stays while something is open', () => {
  const node = (children: string[]) => ({ member: mockupPack().self as never, children });
  const table = (order: string[]) =>
    new Map<string, PackNode>([['p', node(order)], ...order.map(id => [id, node([])] as const)]);
  it('keeps the first order while steady, adds the new last, drops the gone, and starts again when not steady', () => {
    const kept = new Map<string, readonly string[]>();
    steadyOrder(table(['a', 'b', 'c']), kept, true);
    const later = steadyOrder(table(['c', 'a', 'b', 'd']), kept, true);
    expect(later.get('p')?.children).toEqual(['a', 'b', 'c', 'd']);
    expect(steadyOrder(table(['c', 'd']), kept, true).get('p')?.children).toEqual(['c', 'd']);
    const loose = table(['b', 'a']);
    expect(steadyOrder(loose, kept, false)).toBe(loose);
    expect(kept.size).toBe(0);
  });
  it('keeps the node that folds the waiting ones last', () => {
    const kept = new Map<string, readonly string[]>();
    const withMore = (order: string[]) => {
      const nodes = new Map(table(order));
      nodes.set('more:p', { ...node([]), more: { count: 2, word: 'waiting', parent: 'p' } });
      nodes.set('p', node([...order, 'more:p']));
      return nodes;
    };
    steadyOrder(withMore(['a', 'b']), kept, true);
    const later = steadyOrder(withMore(['a', 'b', 'c']), kept, true);
    expect(later.get('p')?.children).toEqual(['a', 'b', 'c', 'more:p']);
  });
});
