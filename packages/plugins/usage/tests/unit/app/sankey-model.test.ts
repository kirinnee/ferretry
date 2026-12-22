import { describe, expect, it } from 'bun:test';
import type { TimeBreakdownRow } from '../../../contract/index.ts';
import { type Filters, startFilters, withKind } from '../../../app/features/time/flame-model.ts';
import {
  buildSankey,
  layoutSankey,
  MAX_NODES,
  NODE_GAP_PX,
  NODE_MIN_PX,
  nodeTone,
  packInputs,
  ribbonPath,
} from '../../../app/features/time/sankey-model.ts';
import { richPack } from './support/time-rich.ts';

const row = (extra: Partial<TimeBreakdownRow> & Pick<TimeBreakdownRow, 'kind' | 'ms'>): TimeBreakdownRow => ({
  waiting: false,
  count: 1,
  ...extra,
});
const all: Filters = { kinds: new Set(), commands: new Set() };
const one = (rows: readonly TimeBreakdownRow[], left = all, open: ReadonlySet<number> = new Set()) =>
  buildSankey([{ ferret: undefined, name: 'This ferret', rows }], left, open);

const ROWS: readonly TimeBreakdownRow[] = [
  row({ kind: 'build', command: 'test', target: 'bun', ms: 600 }),
  row({ kind: 'build', command: 'test', target: 'bun', ms: 100, waiting: true }),
  row({ kind: 'build', command: 'typecheck', target: 'tsc', ms: 200 }),
  row({ kind: 'ci', waiting: true, command: 'ci', target: 'gh', ms: 400 }),
  row({ kind: 'command', tool: 'Bash', command: 'git', target: 'git', ms: 50 }),
  row({ kind: 'command', tool: 'Read', ms: 30 }),
  row({ kind: 'command', tool: 'bash', ms: 20 }),
  row({ kind: 'model', ms: 300 }),
  row({ kind: 'command', other: true, ms: 10 }),
  row({ kind: 'idle', waiting: true, ms: 5_000 }),
  row({ kind: 'sleep', ms: 0, waiting: true }),
];

describe('the sankey graph', () => {
  it('has four fixed columns and every flow adds up', () => {
    const graph = one(ROWS);
    expect(graph.columns.length).toBe(4);
    expect(graph.total).toBe(1710 + 5_000);
    expect(graph.ferrets).toBe(1);
    const first = graph.columns[0] ?? [];
    expect(first.map(node => node.name)).toEqual(['This ferret']);
    expect(first[0]?.ms).toBe(graph.total);
    // what flows into a column is what flows out of the one before
    for (const [index, column] of graph.columns.entries()) {
      const into = column.reduce((sum, node) => sum + node.ms, 0);
      const out = (graph.columns[index - 1] ?? []).reduce((sum, node) => sum + node.out, 0);
      if (index > 0) expect(into).toBe(out);
    }
    const sums = new Map<string, number>();
    for (const link of graph.links) sums.set(link.from, (sums.get(link.from) ?? 0) + link.ms);
    for (const column of graph.columns) for (const node of column) expect(sums.get(node.id) ?? 0).toBe(node.out);
  });

  it('names the nodes with words people use, and keeps a flow that ends early', () => {
    const graph = one(ROWS, all, new Set([0, 1, 2, 3]));
    const names = (column: number): string[] => (graph.columns[column] ?? []).map(node => node.name);
    expect(names(2)).toContain('Tests');
    expect(names(2)).toContain('Commands');
    expect(names(2)).toContain('Read');
    expect(names(2)).toContain('Other names');
    expect(names(3)).toEqual(expect.arrayContaining(['bun', 'tsc', 'gh']));
    // `git` under Git is said once
    expect(names(3)).not.toContain('git');
    const model = (graph.columns[1] ?? []).find(node => node.kind === 'model');
    expect(model?.out).toBe(0);
    expect(model?.ms).toBe(300);
    const shell = (graph.columns[2] ?? []).find(node => node.name === 'Commands');
    // a shell tool with no command word is "Commands"; one that names its command word is that word
    expect(shell?.ms).toBe(20);
    const tests = (graph.columns[2] ?? []).find(node => node.name === 'Tests');
    expect(tests?.waiting).toBe(false);
    expect(tests?.ms).toBe(700);
    const ci = (graph.columns[1] ?? []).find(node => node.kind === 'ci');
    expect(ci?.waiting).toBe(true);
  });

  it('leaves out the kinds and the command words that are ticked off, and says how much', () => {
    const start = one(ROWS, startFilters());
    expect(start.total).toBe(1710);
    expect(start.leftOutMs).toBe(5_000);
    expect(start.columns[1]?.some(node => node.kind === 'idle')).toBe(false);
    const noCi = one(ROWS, withKind(startFilters(), 'ci', false));
    expect(noCi.leftOutMs).toBe(5_400);
    const noTests = one(ROWS, { ...startFilters(), commands: new Set(['test']) });
    expect(noTests.leftOutMs).toBe(5_700);
    expect(one([], startFilters()).total).toBe(0);
  });

  it('joins what is too thin for a label into "N more", and keeps a lone thin node', () => {
    const graph = one(ROWS, all);
    const names = (column: number): string[] => (graph.columns[column] ?? []).map(node => node.name);
    // 2% of 6710 is 134: Tests (700), type check (200) and CI (400) stay; the rest (git, Read, Commands, Other names) join one
    expect(names(2)).toEqual(['Tests', 'Waiting for CI', 'Type check', '4 more']);
    const more = graph.columns[2]?.at(-1);
    expect(more?.more).toBe(4);
    expect(more?.ms).toBe(110);
    // two thin nodes and one more that is not: a single thin node is not folded into "1 more"
    const lone = one(
      [row({ kind: 'build', command: 'test', ms: 1000 }), row({ kind: 'command', tool: 'Read', ms: 5 })],
      all,
    );
    expect(lone.columns[2]?.map(node => node.name)).toEqual(['Tests', 'Read']);
    expect(lone.columns[2]?.some(node => node.more !== undefined)).toBe(false);
  });

  it('folds a crowded column into "N more" that opens, and loses no time', () => {
    const many = Array.from({ length: 20 }, (_, n) =>
      row({ kind: 'command', tool: `tool${String(n).padStart(2, '0')}`, ms: 100 + n }),
    );
    const folded = one(many);
    const column = folded.columns[2] ?? [];
    expect(column.length).toBe(MAX_NODES);
    const more = column.at(-1);
    expect(more?.more).toBe(20 - (MAX_NODES - 1));
    expect(more?.name).toBe('9 more');
    expect(column.reduce((sum, node) => sum + node.ms, 0)).toBe(folded.total);
    expect(folded.links.filter(link => link.to === 'more:2').length).toBe(1);
    const opened = one(many, all, new Set([2]));
    expect(opened.columns[2]?.length).toBe(20);
    expect(opened.columns[2]?.some(node => node.more !== undefined)).toBe(false);
  });

  it('puts a pack in one column of ferrets, and counts their time side by side', () => {
    const graph = buildSankey(packInputs(richPack().lanes), all);
    expect(graph.ferrets).toBe(richPack().lanes.length);
    expect(graph.columns[0]?.length).toBe(richPack().lanes.length);
    expect(graph.columns[0]?.reduce((sum, node) => sum + node.ms, 0)).toBe(graph.total);
    const lanes = richPack().lanes.map(lane => ({ ...lane, breakdown: undefined }));
    expect(packInputs(lanes as never).length).toBe(0);
  });

  it('is the same graph for the same rows, in a fixed order', () => {
    expect(one(ROWS)).toEqual(one([...ROWS].reverse()));
  });
});

describe('the sankey layout', () => {
  const graph = one(ROWS, startFilters());

  it('places every node in the box, never thinner than it can be seen, and every flow as thick as its time', () => {
    const layout = layoutSankey(graph, 640, 360);
    expect(layout.nodes.length).toBe(graph.columns.flat().length);
    for (const placed of layout.nodes) {
      expect(placed.thickness).toBeGreaterThanOrEqual(NODE_MIN_PX);
      expect(placed.b).toBeGreaterThanOrEqual(0);
      expect(placed.a).toBeGreaterThanOrEqual(0);
      expect(placed.a + placed.length).toBeLessThanOrEqual(640 + 0.001);
    }
    expect(layout.links.length).toBe(graph.links.length);
    const column = graph.columns[1] ?? [];
    const gaps = (column.length - 1) * NODE_GAP_PX;
    const used = (layout.nodes.filter(placed => placed.node.column === 1) ?? []).reduce(
      (sum, placed) => sum + placed.thickness,
      0,
    );
    expect(used + gaps).toBeLessThanOrEqual(360 + 0.001);
    // links leave and arrive inside the node they belong to
    for (const link of layout.links) {
      const from = layout.byId.get(link.link.from);
      const to = layout.byId.get(link.link.to);
      expect(link.b0).toBeGreaterThanOrEqual((from?.b ?? 0) - 0.001);
      expect(link.b1).toBeGreaterThanOrEqual((to?.b ?? 0) - 0.001);
    }
  });

  it('says nothing is drawn for an empty graph, and skips a flow whose node is gone', () => {
    const empty = layoutSankey(one([], startFilters()), 640, 360);
    expect(empty.nodes).toEqual([]);
    expect(empty.links).toEqual([]);
    const lost = layoutSankey({ ...graph, links: [{ from: 'x', to: 'y', ms: 5 }] }, 640, 360);
    expect(lost.links).toEqual([]);
    expect(
      ribbonPath(lost, { link: { from: 'x', to: 'y', ms: 5 }, b0: 0, b1: 0, thickness: 1 }, false, {
        flow: 640,
        across: 360,
      }),
    ).toBe('');
  });

  it('draws a ribbon left to right on a desktop and top to bottom on a phone, inside the box', () => {
    const layout = layoutSankey(graph, 640, 360);
    const link = layout.links[0];
    if (link === undefined) throw new Error('no link');
    const flat = ribbonPath(layout, link, false, { flow: 640, across: 360 });
    const down = ribbonPath(layout, link, true, { flow: 640, across: 360 });
    expect(flat.startsWith('M ')).toBe(true);
    expect(flat.endsWith('Z')).toBe(true);
    expect(flat).not.toBe(down);
    const numbers = (flat.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
    expect(numbers.length).toBeGreaterThan(10);
    // across values (every second number) are clamped into the box
    const across = numbers.filter((_, at) => at % 2 === 1);
    for (const value of across) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(360);
    }
  });

  it('colours a node by its kind, and a ferret or a "more" with a neutral', () => {
    const first = graph.columns[0]?.[0];
    const kinded = graph.columns[1]?.[0];
    if (first === undefined || kinded === undefined) throw new Error('no node');
    expect(nodeTone(first)).toBe('var(--fg-soft)');
    expect(nodeTone(kinded)).toMatch(/^var\(--/);
    expect(nodeTone(kinded)).not.toBe(nodeTone(first));
  });
});
