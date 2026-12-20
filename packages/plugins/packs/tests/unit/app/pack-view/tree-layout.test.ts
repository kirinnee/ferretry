import { describe, expect, it } from 'bun:test';
import { membersOf, type PackNode, treeOf } from '../../../../app/lib/pack-model.ts';
import {
  COL_GAP,
  fitView,
  openView,
  READ_SCALE,
  layoutTree,
  MAX_SCALE,
  MIN_SCALE,
  NODE_H,
  NODE_W,
  PAD,
  panBy,
  zoomAt,
} from '../../../../app/features/pack-tree/tree-layout.ts';
import { bigPack, pricedMockupPack } from '../../support/pack-fixtures.ts';

const layoutOf = (table = pricedMockupPack(), limit?: number) => {
  const tree = treeOf(membersOf(table));
  return layoutTree(tree.root, tree.nodes, limit);
};

describe('layoutTree', () => {
  it('puts each depth in its own column, left to right', () => {
    const laid = layoutOf();
    const x = new Map(laid.nodes.map(node => [node.id, node.x]));
    expect(x.get('f-mara')).toBe(PAD);
    expect(x.get('f-tobi')).toBe(PAD + NODE_W + COL_GAP);
    expect(x.get('f-ines')).toBe(PAD + 2 * (NODE_W + COL_GAP));
    expect(laid.width).toBe(PAD * 2 + 3 * NODE_W + 2 * COL_GAP);
  });
  it('centres a parent on its children and never overlaps two boxes in a column', () => {
    const laid = layoutOf();
    const at = new Map(laid.nodes.map(node => [node.id, node]));
    const tobi = at.get('f-tobi');
    const ines = at.get('f-ines');
    const wren = at.get('f-wren');
    expect(tobi?.y).toBe(((ines?.y ?? 0) + (wren?.y ?? 0)) / 2);
    for (const a of laid.nodes)
      for (const b of laid.nodes)
        if (a.id < b.id && a.depth === b.depth) expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(NODE_H);
    expect(laid.height).toBeGreaterThan(NODE_H);
  });
  it('joins every child to its parent with one curve', () => {
    const laid = layoutOf();
    expect(laid.links).toHaveLength(laid.nodes.length - 1);
    expect(laid.links[0]?.d).toMatch(/^M\d+ [\d.]+C/u);
  });
  it('draws at most the limit, breadth first, so no child is drawn without its parent', () => {
    const big = layoutOf(bigPack(60, 300), 150);
    expect(big.nodes).toHaveLength(150);
    const drawn = new Set(big.nodes.map(node => node.id));
    for (const link of big.links) expect(drawn.has(link.from) && drawn.has(link.to)).toBe(true);
    expect(layoutOf(pricedMockupPack(), 2).nodes.map(node => node.id)).toEqual(['f-mara', 'f-tobi']);
  });
  it('lays out 361 members in one pass', () => {
    expect(layoutOf(bigPack(60, 300)).nodes).toHaveLength(361);
  });
  it('is empty for no root, an unknown root, or a lone root', () => {
    expect(layoutTree(undefined, new Map()).nodes).toEqual([]);
    expect(layoutTree('x', new Map()).width).toBe(0);
    const lone = layoutOf({ ...pricedMockupPack(), rows: [] });
    expect(lone.nodes).toHaveLength(1);
    expect(lone.links).toEqual([]);
  });
  it('skips a listed child that is not a node', () => {
    const tree = treeOf(membersOf(pricedMockupPack()));
    const nodes = new Map(tree.nodes);
    nodes.set('f-mara', { ...(nodes.get('f-mara') as PackNode), children: ['ghost', 'f-tobi'] });
    expect(layoutTree('f-mara', nodes).nodes.map(node => node.id)).toContain('f-tobi');
  });
});

describe('the view', () => {
  const layout = layoutOf();
  it('fits the whole tree, centred, and never above life size', () => {
    expect(fitView(layout, { width: 4_000, height: 4_000 }).scale).toBe(1);
    const small = fitView(layout, { width: layout.width / 2, height: 4_000 });
    expect(small.scale).toBeCloseTo(0.5, 2);
    expect(fitView(layout, { width: 0, height: 0 })).toEqual({ x: 0, y: 0, scale: 1 });
    expect(fitView({ nodes: [], links: [], width: 0, height: 0 }, { width: 100, height: 100 }).scale).toBe(1);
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
    expect(top + NODE_H * opened.scale).toBeLessThanOrEqual(viewport.height);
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
