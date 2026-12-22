import { describe, expect, it } from 'bun:test';
import type { TimeBreakdownRow } from '../../../contract/index.ts';
import { type Filters, startFilters, withKind } from '../../../app/features/time/flame-model.ts';
import {
  buildSankey,
  buildSankeyTree,
  fitLabel,
  figuresOf,
  layoutSankey,
  leftOutLine,
  linkKey,
  linkSentence,
  MAX_NODES,
  NODE_GAP_PX,
  NODE_MIN_PX,
  nodeSentence,
  nodeTone,
  packInputs,
  pickSentence,
  ribbonPath,
  type SankeyGraph,
  type SankeyInput,
  type SankeyNode,
  shadeOf,
  traceOf,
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

/** The column with this real number (a graph draws only the columns that have something in them). */
const col = (graph: SankeyGraph, column: number) => graph.columns.find(each => each[0]?.column === column) ?? [];
const MIN = 60_000;
const two = (rowsA: readonly TimeBreakdownRow[], rowsB: readonly TimeBreakdownRow[], left = all) =>
  buildSankey(
    [
      { ferret: 'a', name: 'milo', rows: rowsA },
      { ferret: 'b', name: 'tess', rows: rowsB },
    ],
    left,
  );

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
  it('has no first column over one ferret, and every flow adds up', () => {
    const graph = one(ROWS);
    expect(graph.columns.length).toBe(3);
    expect(graph.words).toEqual(['Kind of work', 'Command or tool', 'Program']);
    expect(graph.total).toBe(1710 + 5_000);
    expect(graph.ferrets).toBe(1);
    expect(graph.columns.flat().some(node => node.column === 0)).toBe(false);
    expect(graph.columns[0]?.reduce((sum, node) => sum + node.ms, 0)).toBe(graph.total);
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

  it('says nothing twice: a word the kind already says is not said again, and the program takes its place', () => {
    const ci = one([row({ kind: 'ci', waiting: true, command: 'ci', target: 'gh', ms: 400 })]);
    expect(ci.columns.map(column => column.map(node => node.name))).toEqual([['Waiting for CI'], ['gh']]);
    expect(col(ci, 2)[0]?.column).toBe(2);
    // with no program under it, the kind says it all
    const bare = one([row({ kind: 'ferret', waiting: true, command: 'ferret', ms: 400 })]);
    expect(bare.columns.map(column => column.map(node => node.name))).toEqual([['Waiting for another ferret']]);
    // a word that is not the kind's own word stays
    const tests = one([row({ kind: 'build', command: 'test', target: 'bun', ms: 400 })]);
    expect(tests.columns.map(column => column.map(node => node.name))).toEqual([
      ['Builds and tests here'],
      ['Tests'],
      ['bun'],
    ]);
    // the list says it the same way
    expect(
      buildSankeyTree(
        [{ ferret: undefined, name: 'x', rows: [row({ kind: 'ci', command: 'ci', target: 'gh', ms: 400 })] }],
        all,
      ).map(each => each.name),
    ).toEqual(['Waiting for CI', 'gh']);
  });

  it('keeps the ferret column over a pack, and draws no column nobody filled', () => {
    const graph = two(ROWS, ROWS);
    expect(graph.columns.length).toBe(4);
    expect(graph.words).toEqual(['Ferrets', 'Kind of work', 'Command or tool', 'Program']);
    expect(graph.columns[0]?.map(node => node.name)).toEqual(['milo', 'tess']);
    // every node over a pack says how much each ferret put into it, largest first
    const tests = col(graph, 2).find(node => node.name === 'Tests');
    expect(tests?.byFerret).toEqual([
      { name: 'milo', ms: 700 },
      { name: 'tess', ms: 700 },
    ]);
    // over one ferret there is nothing to say per ferret
    expect(col(one(ROWS), 2)[0]?.byFerret).toBeUndefined();
    // only a kind, nothing under it: one column
    const lone = one([row({ kind: 'model', ms: 5 })]);
    expect(lone.columns.length).toBe(1);
    expect(lone.words).toEqual(['Kind of work']);
    expect(layoutSankey(lone, 640, 360).nodes.length).toBe(1);
    expect(layoutSankey(lone, 640, 360).step).toBe(0);
  });

  it('names the nodes with words people use, and keeps a flow that ends early', () => {
    const graph = one(ROWS, all, new Set([0, 1, 2, 3]));
    const names = (column: number): string[] => col(graph, column).map(node => node.name);
    expect(names(2)).toContain('Tests');
    expect(names(2)).toContain('Commands');
    expect(names(2)).toContain('Read');
    expect(names(2)).toContain('Other names');
    expect(names(3)).toEqual(expect.arrayContaining(['bun', 'tsc']));
    // a word that is the kind's own word is not said twice: the program takes its place, and there is no fourth level
    expect(names(2)).toContain('gh');
    expect(names(2)).not.toContain('Waiting for CI');
    expect(names(3)).not.toContain('gh');
    // `git` under Git is said once
    expect(names(3)).not.toContain('git');
    const model = col(graph, 1).find(node => node.kind === 'model');
    expect(model?.out).toBe(0);
    expect(model?.ms).toBe(300);
    const shell = col(graph, 2).find(node => node.name === 'Commands');
    // a shell tool with no command word is "Commands"; one that names its command word is that word
    expect(shell?.ms).toBe(20);
    const tests = col(graph, 2).find(node => node.name === 'Tests');
    expect(tests?.waiting).toBe(false);
    expect(tests?.ms).toBe(700);
    const ci = col(graph, 1).find(node => node.kind === 'ci');
    expect(ci?.waiting).toBe(true);
  });

  it('leaves out the kinds and the command words that are ticked off, and says how much', () => {
    const start = one(ROWS, startFilters());
    expect(start.total).toBe(1710);
    expect(start.leftOut).toEqual([{ name: 'idle', ms: 5_000 }]);
    expect(leftOutLine(start)).toBe('Left out: idle 5 s.');
    expect(col(start, 1).some(node => node.kind === 'idle')).toBe(false);
    const noCi = one(ROWS, withKind(startFilters(), 'ci', false));
    expect(noCi.leftOut).toEqual([
      { name: 'idle', ms: 5_000 },
      { name: 'waiting for CI', ms: 400 },
    ]);
    const noTests = one(ROWS, { ...startFilters(), commands: new Set(['test']) });
    expect(noTests.leftOut).toEqual([
      { name: 'idle', ms: 5_000 },
      { name: 'Tests', ms: 700 },
    ]);
    // a kind left out that has no time says nothing: never "0 s"
    const quiet = one(ROWS, withKind(startFilters(), 'sleep', false));
    expect(quiet.leftOut.map(each => each.name)).toEqual(['idle']);
    expect(leftOutLine(one(ROWS, all))).toBeUndefined();
    expect(one([], startFilters()).total).toBe(0);
  });

  it('joins what is too thin for a label into "N more", and keeps a lone thin node', () => {
    const graph = one(ROWS, all);
    const names = (column: number): string[] => col(graph, column).map(node => node.name);
    // 3% of 6710 is 201: Tests (700) and CI (400) stay; the rest (type check, git, Read, Commands, Other names) join one
    expect(names(2)).toEqual(['Tests', 'gh', '5 more']);
    const more = col(graph, 2).at(-1);
    expect(more?.more).toBe(5);
    expect(more?.ms).toBe(310);
    // two thin nodes and one more that is not: a single thin node is not folded into "1 more"
    const lone = one(
      [row({ kind: 'build', command: 'test', ms: 1000 }), row({ kind: 'command', tool: 'Read', ms: 5 })],
      all,
    );
    expect(col(lone, 2).map(node => node.name)).toEqual(['Tests', 'Read']);
    expect(col(lone, 2).some(node => node.more !== undefined)).toBe(false);
  });

  it('folds a crowded column into "N more" that opens, and loses no time', () => {
    const many = Array.from({ length: 20 }, (_, n) =>
      row({ kind: 'command', tool: `tool${String(n).padStart(2, '0')}`, ms: 100 + n }),
    );
    const folded = one(many);
    const column = col(folded, 2);
    expect(column.length).toBe(MAX_NODES);
    const more = column.at(-1);
    expect(more?.more).toBe(20 - (MAX_NODES - 1));
    expect(more?.name).toBe(`${String(20 - (MAX_NODES - 1))} more`);
    expect(folded.closable).toEqual([]);
    expect(column.reduce((sum, node) => sum + node.ms, 0)).toBe(folded.total);
    expect(folded.links.filter(link => link.to === 'more:2').length).toBe(1);
    const opened = one(many, all, new Set([2]));
    expect(col(opened, 2).length).toBe(20);
    expect(col(opened, 2).some(node => node.more !== undefined)).toBe(false);
    // an open column can be closed again; one that has nothing to fold cannot
    expect(opened.closable).toEqual([2]);
    expect(one(many, all, new Set([1])).closable).toEqual([]);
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
    const column = col(graph, 1);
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
    const first = two(ROWS, ROWS).columns[0]?.[0];
    const kinded = graph.columns[0]?.[0];
    if (first === undefined || kinded === undefined) throw new Error('no node');
    expect(nodeTone(first)).toBe('var(--fg-soft)');
    expect(nodeTone(kinded)).toMatch(/^var\(--/);
    expect(nodeTone(kinded)).not.toBe(nodeTone(first));
  });
});

describe('the words on the picture', () => {
  it('cuts a name before the next label, drops the figures when there is room for one line, and says nothing when there is none', () => {
    const figures = '3 h 33 min · 45%';
    expect(fitLabel('Tests', figures, 200, 40)).toEqual({ name: 'Tests', figures });
    expect(fitLabel('Tests', figures, 200, 20)).toEqual({ name: 'Tests' });
    // the figures are never cut: too narrow for them, only the name
    expect(fitLabel('Tests', figures, 60, 40)).toEqual({ name: 'Tests' });
    expect(fitLabel('Waiting for another ferret', figures, 80, 20)?.name).toBe('Waiting for…');
    expect(fitLabel('Tests', figures, 80, 10)).toBeUndefined();
    expect(fitLabel('Tests', figures, 12, 40)).toBeUndefined();
    expect(figuresOf({ total: 600_000 }, { ms: 60_000 })).toBe('1 min · 10%');
  });

  it('gives neighbours different shades', () => {
    expect(shadeOf(0)).not.toBe(shadeOf(1));
    expect(shadeOf(1)).not.toBe(shadeOf(2));
    expect(shadeOf(2)).not.toBe(shadeOf(0));
    expect(shadeOf(3)).toBe(shadeOf(0));
  });
});

describe('following a path', () => {
  const rowsA = [
    row({ kind: 'build', command: 'test', target: 'bun', ms: 40 * MIN }),
    row({ kind: 'ci', waiting: true, command: 'ci', target: 'gh', ms: 10 * MIN }),
    row({ kind: 'model', ms: 5 * MIN }),
    row({ kind: 'command', tool: 'Read', ms: 1 * MIN }),
  ];
  const rowsB = [row({ kind: 'build', command: 'test', target: 'bun', ms: 9 * MIN })];
  const graph = two(rowsA, rowsB);
  const node = (id: string): SankeyNode => graph.columns.flat().find(each => each.id === id) as SankeyNode;

  it('keeps the whole path of a node and fades the rest', () => {
    const trace = traceOf(graph, { node: 'k:build' });
    expect([...trace.nodes].sort()).toEqual(['f:a', 'f:b', 'k:build', 'p:w:build:c:test:bun', 'w:build:c:test']);
    expect(trace.links.has('f:a>k:build')).toBe(true);
    expect(trace.links.has('f:a>k:ci')).toBe(false);
    expect(trace.nodes.has('k:model')).toBe(false);
  });

  it('keeps the whole path of a flow: what leads to it and what comes of it', () => {
    const key = linkKey({ from: 'k:build', to: 'w:build:c:test' });
    const trace = traceOf(graph, { link: key });
    expect(trace.nodes.has('f:a')).toBe(true);
    expect(trace.nodes.has('p:w:build:c:test:bun')).toBe(true);
    expect(trace.nodes.has('k:ci')).toBe(false);
    expect(trace.links.has(key)).toBe(true);
    // a flow that is not in the picture follows nothing
    expect(traceOf(graph, { link: 'x>y' })).toEqual({ nodes: new Set(), links: new Set() });
  });

  it('says a node in words: its share, who spent it, where it went, all of it or the largest', () => {
    expect(nodeSentence(graph, node('w:build:c:test'))).toBe(
      'Tests: 49 min, 75% of the ferret time. milo 40 min, tess 9 min. All of it ran bun.',
    );
    expect(nodeSentence(graph, node('k:build'))).toBe(
      'Builds and tests here: 49 min, 75% of the ferret time. milo 40 min, tess 9 min. All of it went to Tests.',
    );
    // a ferret says where its time went, three at most and how many more
    expect(nodeSentence(graph, node('f:a'))).toBe(
      'milo: 56 min, 86% of the ferret time. Spent on Builds and tests here 40 min, Waiting for CI 10 min, Model thinking 5 min, 1 more.',
    );
    // what ends here is said, and one ferret is named alone
    expect(nodeSentence(graph, node('k:model'))).toBe(
      'Model thinking: 5 min, 8% of the ferret time. Only milo. 5 min ends here.',
    );
  });

  it('says a node over one ferret without a who, and the time as the time', () => {
    const single = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: 6 * MIN }),
      row({ kind: 'ci', command: 'ci', target: 'gh', ms: 4 * MIN }),
    ]);
    const tests = col(single, 2).find(each => each.name === 'Tests') as SankeyNode;
    expect(nodeSentence(single, tests)).toBe('Tests: 6 min, 60% of the time. All of it ran bun.');
    // a node whose time flows on in parts says "ran" with each
    const split = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: 90_000 }),
      row({ kind: 'build', command: 'test', target: 'node', ms: 30_000 }),
    ]);
    expect(nodeSentence(split, col(split, 2)[0] as SankeyNode)).toBe(
      'Tests: 2 min, 100% of the time. Ran bun 1.5 min, node 30 s.',
    );
  });

  it('lists the first three ferrets and how many more', () => {
    const four = buildSankey(
      ['a', 'b', 'c', 'd'].map((name, at) => ({
        ferret: name,
        name,
        rows: [row({ kind: 'build', command: 'test', target: 'bun', ms: (4 - at) * MIN })],
      })),
      all,
    );
    expect(nodeSentence(four, col(four, 2)[0] as SankeyNode)).toContain('a 4 min, b 3 min, c 2 min, 1 more.');
  });

  it('says a "N more" node opens, a flow in words, and nothing for what is no longer there', () => {
    const many = Array.from({ length: 20 }, (_, n) =>
      row({ kind: 'command', tool: `tool${String(n).padStart(2, '0')}`, ms: 100 + n }),
    );
    const folded = one(many);
    const more = col(folded, 2).at(-1) as SankeyNode;
    expect(nodeSentence(folded, more)).toContain('Tap to open each one.');
    expect(linkSentence(graph, { from: 'k:build', to: 'w:build:c:test', ms: 49 * MIN })).toBe(
      'Builds and tests here to Tests: 49 min, 75% of the ferret time.',
    );
    expect(linkSentence(graph, { from: 'x', to: 'y', ms: MIN })).toBe(' to : 1 min, 2% of the ferret time.');
    expect(pickSentence(graph, { node: 'k:model' })).toBe(nodeSentence(graph, node('k:model')));
    expect(pickSentence(graph, { node: 'gone' })).toBeUndefined();
    expect(pickSentence(graph, { link: 'f:a>k:model' })).toContain('milo to Model thinking');
    expect(pickSentence(graph, { link: 'x>y' })).toBeUndefined();
  });
});

describe('the list over one ferret and over a pack', () => {
  const single: readonly SankeyInput[] = [
    {
      ferret: undefined,
      name: 'This ferret',
      rows: Array.from({ length: 20 }, (_, n) =>
        row({ kind: 'command', tool: `tool${String(n).padStart(2, '0')}`, ms: 100 + n }),
      ),
    },
  ];

  it('has no ferret row over one ferret: it starts at the kind of work', () => {
    const rows = buildSankeyTree(single, all);
    expect(rows[0]?.depth).toBe(0);
    expect(rows[0]?.name).toBe('Other commands and tools');
    expect(rows[0]?.id).toBe('/k:command');
    expect(rows.some(each => each.name === 'This ferret')).toBe(false);
  });

  it('closes an opened "N more" again with a row of its own', () => {
    const closed = buildSankeyTree(single, all);
    expect(closed.some(each => each.fewer === true)).toBe(false);
    expect(closed.find(each => each.more !== undefined)?.name).toBe(`${String(20 - (MAX_NODES - 1))} more`);
    const open = buildSankeyTree(single, all, new Set(['/k:command']));
    const fewer = open.find(each => each.fewer === true);
    expect(fewer?.name).toBe('Show fewer');
    expect(fewer?.parent).toBe('/k:command');
    expect(open.some(each => each.more !== undefined)).toBe(false);
    // a parent with room for all of its children has nothing to close
    const roomy = buildSankeyTree(
      [{ ferret: undefined, name: 'This ferret', rows: [row({ kind: 'command', tool: 'Read', ms: 5 })] }],
      all,
      new Set(['/k:command']),
    );
    expect(roomy.some(each => each.fewer === true)).toBe(false);
  });
});
