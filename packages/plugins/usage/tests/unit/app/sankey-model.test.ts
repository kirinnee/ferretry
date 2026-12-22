import { describe, expect, it } from 'bun:test';
import type { TimeBreakdownRow } from '../../../contract/index.ts';
import { type Filters, startFilters, withCommand, withKind } from '../../../app/features/time/flame-model.ts';
import {
  buildSankey,
  atLeast,
  buildSankeyTree,
  duration,
  figuresOf,
  fitLabel,
  introLine,
  scopeWords,
  revealMore,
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
  NODE_BAR_PX,
  levelsLine,
  shortKindWord,
  SHORT_KIND_WORD,
  spreadLabels,
  wantedAcross,
  type SankeyGraph,
  type SankeyInput,
  type SankeyLink,
  type SankeyNode,
  shadeOf,
  traceOf,
} from '../../../app/features/time/sankey-model.ts';
import { KIND_WORD } from '../../../app/features/time/time-model.ts';
import { richPack } from './support/time-rich.ts';

const row = (extra: Partial<TimeBreakdownRow> & Pick<TimeBreakdownRow, 'kind' | 'ms'>): TimeBreakdownRow => ({
  waiting: false,
  count: 1,
  ...extra,
});
const all: Filters = { kinds: new Set(), commands: new Set() };
const one = (rows: readonly TimeBreakdownRow[], left = all) =>
  buildSankey([{ ferret: undefined, name: 'This ferret', rows }], left);

/** The column with this real number (a graph draws only the columns that have something in them). */
const col = (graph: SankeyGraph, column: number) => graph.columns.find(each => each[0]?.column === column) ?? [];
/** What a column says: its drawn nodes, never the invisible places that keep room for a flow with no type. */
/** Every name of a column, the ones folded into "N more" too. */
const everyName = (graph: SankeyGraph, column: number): string[] =>
  col(graph, column)
    .filter(node => node.through !== true)
    .flatMap(node => node.members?.map(member => member.name) ?? [node.name]);
const names = (graph: SankeyGraph, column: number): string[] =>
  col(graph, column)
    .filter(node => node.through !== true)
    .map(node => node.name);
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
    expect(graph.words).toEqual(['Kind of work', 'Type of command', 'Program or tool']);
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

  it('puts programs and tools always in the last column, types of command in the third', () => {
    const graph = one(ROWS, all);
    expect(everyName(graph, 2).sort()).toEqual(['Commands', 'Tests', 'Type check']);
    expect(everyName(graph, 3).sort()).toEqual(['Other names', 'Read', 'bun', 'gh', 'git', 'tsc']);
    // a flow with no type to say (gh under Waiting for CI, git, Read) passes the third column in an invisible place of its own
    const through = col(graph, 2).filter(node => node.through === true);
    expect(through.map(node => node.ms)).toContain(400);
    expect(through.every(node => node.name === '')).toBe(true);
    const gh = graph.links.find(link => link.to === 'p:ci:gh');
    expect(gh?.from).toBe('t:p:ci:gh');
    expect(graph.links.find(link => link.to === 't:p:ci:gh')?.from).toBe('k:ci');
    // `git` is said once, and a name its parent already says is drawn once
    expect(names(graph, 2)).not.toContain('git');
  });

  it('keeps the ferret column over a pack, and draws no column nobody filled', () => {
    const graph = two(ROWS, ROWS);
    expect(graph.columns.length).toBe(4);
    expect(graph.words).toEqual(['Ferrets', 'Kind of work', 'Type of command', 'Program or tool']);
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

  it('says nothing twice, and leaves the third column out when only invisible places are in it', () => {
    // a type that only repeats its kind is not drawn; the program stands in the last column
    const ci = one([row({ kind: 'ci', waiting: true, command: 'ci', target: 'gh', ms: 400 })]);
    expect(ci.columns.map(column => column.map(node => node.name))).toEqual([['Waiting for CI'], ['gh']]);
    expect(ci.words).toEqual(['Kind of work', 'Program or tool']);
    expect(col(ci, 3)[0]?.column).toBe(3);
    expect(ci.links).toEqual([{ from: 'k:ci', to: 'p:ci:gh', ms: 400 }]);
    // with no program under it the kind says it all
    const bare = one([row({ kind: 'ferret', waiting: true, command: 'ferret', ms: 400 })]);
    expect(bare.columns.map(column => column.map(node => node.name))).toEqual([['Waiting for another ferret']]);
    // a name the kind already says ends the flow at the kind
    const sleep = one([row({ kind: 'sleep', waiting: true, command: 'sleep', target: 'sleep', ms: 400 })]);
    expect(sleep.columns.map(column => column.map(node => node.name))).toEqual([['Waiting in a sleep']]);
    // git and a tool stand in the last column, straight from their kind
    const git = one([
      row({ kind: 'command', tool: 'Bash', command: 'git', target: 'git', ms: 400 }),
      row({ kind: 'command', tool: 'Bash', command: 'git', ms: 100 }),
      row({ kind: 'command', tool: 'Edit', ms: 200 }),
    ]);
    expect(git.columns.map(column => column.map(node => node.name))).toEqual([
      ['Other commands and tools'],
      ['git', 'Edit'],
    ]);
    // a type that is not its kind's own word stays, with its program
    const tests = one([row({ kind: 'build', command: 'test', target: 'bun', ms: 400 })]);
    expect(tests.columns.map(column => column.map(node => node.name))).toEqual([
      ['Builds and tests here'],
      ['Tests'],
      ['bun'],
    ]);
    // the list says it the same way
    expect(
      buildSankeyTree(
        [
          {
            ferret: undefined,
            name: 'x',
            rows: [row({ kind: 'ci', command: 'ci', target: 'gh', ms: 400 })],
          },
        ],
        all,
      ).map(each => each.name),
    ).toEqual(['Waiting for CI', 'gh']);
  });

  it('keeps the places of the folded programs as one invisible place, and the picture still adds up', () => {
    const many = Array.from({ length: 20 }, (_, n) =>
      row({ kind: 'command', tool: `tool${String(n).padStart(2, '0')}`, ms: 100 + n }),
    );
    const rows = [...many, row({ kind: 'build', command: 'test', target: 'bun', ms: 300 })];
    const graph = one(rows);
    const third = col(graph, 2);
    // the places of the programs that folded into "N more" are one invisible place, not a dozen
    expect(third.filter(node => node.through === true).length).toBe(MAX_NODES - 1);
    expect(third.filter(node => node.through === true && node.id === 't:more').length).toBe(1);
    expect(third.reduce((sum, node) => sum + node.ms, 0)).toBe(col(graph, 3).reduce((sum, node) => sum + node.ms, 0));
  });

  it('names the nodes with words people use, and keeps a flow that ends early', () => {
    const graph = one(ROWS, all);
    expect(everyName(graph, 2)).toContain('Tests');
    expect(everyName(graph, 2)).toContain('Commands');
    expect(everyName(graph, 3)).toContain('Other names');
    expect(everyName(graph, 3)).toEqual(expect.arrayContaining(['bun', 'tsc', 'gh']));
    const model = col(graph, 1).find(node => node.kind === 'model');
    expect(model?.out).toBe(0);
    expect(model?.ms).toBe(300);
    // a shell tool with no command word is "Commands"; it ends there (folded or not, the node or its member says it)
    const shell =
      col(graph, 2).find(node => node.name === 'Commands') ??
      col(graph, 2)
        .flatMap(node => node.members ?? [])
        .find(member => member.name === 'Commands');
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

  it('says the total, the ferrets side by side and what was left out, in one line', () => {
    expect(introLine(one(ROWS, startFilters()))).toBe('2 s of work and waiting. Left out: idle 5 s.');
    expect(introLine(one([row({ kind: 'model', ms: 40 * MIN })]))).toBe('40 min of work and waiting.');
    const pack = two([row({ kind: 'model', ms: 40 * MIN })], [row({ kind: 'model', ms: 25 * MIN })]);
    expect(introLine(pack)).toBe('1 h 5 min of work and waiting, 2 ferrets side by side.');
    expect(introLine({ ...pack, leftOut: [{ name: 'idle', ms: 52 * 60 * MIN }] })).toBe(
      '1 h 5 min of work and waiting, 2 ferrets side by side. Left out: idle 52 h.',
    );
  });

  it('names a band that skips a column on its whole length, and says "at least" on flows and amounts by the rule of the labels', () => {
    const graph = one([
      row({ kind: 'ci', command: 'ci', target: 'gh', ms: 59 * MIN }),
      row({ kind: 'build', command: 'test', target: 'bun', ms: 10 * MIN }),
      row({ kind: 'build', other: true, ms: MIN }),
    ]);
    const place = graph.columns.flat().find(node => node.through === true);
    // before the invisible place and after it, the same name: "Waiting for CI to gh"
    for (const link of graph.links.filter(each => each.from === place?.id || each.to === place?.id))
      expect(linkSentence(graph, link)).toMatch(/^Waiting for CI to gh: 59 min, \d+%\.$/);
    // a flow into a floor says so; one into an exact node does not
    const into = graph.links.find(each => each.to === 'w:build:c:test') as SankeyLink;
    expect(linkSentence(graph, into)).toContain('Tests: at least 10 min');
    // the amounts in a sentence follow the node: where it went on to, who spent it
    const kind = col(graph, 1).find(node => node.name === KIND_WORD.build) as SankeyNode;
    expect(nodeSentence(graph, kind)).toContain('Tests at least 10 min');
  });

  it('says the most used program from every cell, folded ones too, and never a tool or "Other names"', () => {
    const many = Array.from({ length: 12 }, (_, n) =>
      row({
        kind: 'command',
        command: 'lint',
        target: `prog${String(n).padStart(2, '0')}`,
        ms: n === 11 ? 40 * MIN : 10 * MIN,
      }),
    );
    // prog11 is the biggest (40 against 10), and a tool is bigger than any program: it is no program
    const graph = one([
      ...many,
      row({ kind: 'command', tool: 'Edit', ms: 200 * MIN }),
      row({ kind: 'command', other: true, ms: 5 * MIN }),
    ]);
    const kind = col(graph, 1).find(node => node.name === KIND_WORD.command) as SankeyNode;
    expect(nodeSentence(graph, kind)).toContain('Most used program: prog11.');
    // the lead (30 min) is smaller than all that hides in "Other names" (300 min): no sentence
    const hidden = one([...many, row({ kind: 'command', other: true, ms: 300 * MIN })]);
    const hiddenKind = col(hidden, 1).find(node => node.name === KIND_WORD.command) as SankeyNode;
    expect(nodeSentence(hidden, hiddenKind)).not.toContain('program');
    // only tools: no sentence at all
    const tools = one([
      row({ kind: 'command', tool: 'Edit', ms: MIN }),
      row({ kind: 'command', tool: 'Read', ms: MIN }),
    ]);
    const only = col(tools, 1)[0] as SankeyNode;
    expect(nodeSentence(tools, only)).not.toContain('program');
  });

  it('names the most used program only when its lead is at least all the "Other names" time, whatever the split', () => {
    const say = (bun: number, tsc: number, other: number): string => {
      const rows = [
        row({ kind: 'build', command: 'test', target: 'bun', ms: bun * MIN }),
        row({ kind: 'build', command: 'test', target: 'tsc', ms: tsc * MIN }),
        ...(other > 0 ? [row({ kind: 'build', other: true, ms: other * MIN })] : []),
      ];
      const graph = one(rows);
      return nodeSentence(graph, col(graph, 1).find(node => node.name === KIND_WORD.build) as SankeyNode);
    };
    expect(say(40, 35, 30)).not.toContain('program');
    expect(say(70, 35, 30)).toContain('Most used program: bun.');
    // "All of it ran bun" only when nothing hides in "Other names"
    expect(say(40, 0, 0)).toContain('All of it ran bun.');
    expect(say(40, 0, 3)).not.toContain('All of it');
    expect(say(40, 0, 3)).toContain('Most used program: bun.');
    // property: whatever the hidden time is made of, a named program is truly the largest (ties allowed)
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    for (let round = 0; round < 200; round += 1) {
      const sizes = [1 + Math.floor(next() * 60), 1 + Math.floor(next() * 60), 1 + Math.floor(next() * 60)];
      const other = Math.floor(next() * 80);
      const said = say(sizes[0] as number, sizes[1] as number, other);
      const named = /Most used program: (\w+)\./.exec(said)?.[1] ?? /All of it ran (\w+)\./.exec(said)?.[1];
      if (named === undefined) continue;
      // the hidden time could all belong to the other program
      const bun = (sizes[0] as number) + (named === 'bun' ? 0 : other);
      const tsc = (sizes[1] as number) + (named === 'tsc' ? 0 : other);
      expect(named === 'bun' ? bun >= (sizes[1] as number) + other : tsc >= (sizes[0] as number) + other).toBe(true);
    }
  });

  it('for a picked type, counts all "Other names" of its kind: poured runs never pass through the type', () => {
    const graph = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: 40 * MIN }),
      row({ kind: 'build', other: true, ms: 30 * MIN }),
    ]);
    const tests = col(graph, 2).find(node => node.name === 'Tests') as SankeyNode;
    const said = nodeSentence(graph, tests);
    expect(said).not.toContain('All of it ran');
    expect(said).toContain('Most used program: bun.');
    // with more hidden than the lead, nothing is said
    const more = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: 40 * MIN }),
      row({ kind: 'build', other: true, ms: 50 * MIN }),
    ]);
    expect(nodeSentence(more, col(more, 2).find(node => node.name === 'Tests') as SankeyNode)).not.toContain('program');
  });

  it('never says "Only X" of a floor, names a flow of several kinds after none, and says what a "N more" holds', () => {
    const pack = buildSankey(
      [
        { ferret: 'a', name: 'milo', rows: [row({ kind: 'build', command: 'test', target: 'bun', ms: 40 * MIN })] },
        { ferret: 'b', name: 'tess', rows: [row({ kind: 'build', other: true, ms: 5 * MIN })] },
      ],
      all,
    );
    const tests = col(pack, 2).find(node => node.name === 'Tests') as SankeyNode;
    expect(nodeSentence(pack, tests)).toContain('milo at least 40 min.');
    expect(nodeSentence(pack, tests)).not.toContain('Only milo');
    // a band into "N more" that gathers several kinds is named after none of them
    const many = one([
      ...Array.from({ length: 12 }, (_, n) =>
        row({
          kind: n % 2 === 0 ? 'build' : 'command',
          tool: `t${String(n).padStart(2, '0')}`,
          ms: n < 2 ? 40 * MIN : 1_000 + n,
        }),
      ),
    ]);
    const more = col(many, 3).find(node => node.more !== undefined) as SankeyNode;
    const into = many.links.filter(link => link.to === more.id || link.to === `t:more`);
    expect(into.length).toBeGreaterThan(0);
    for (const link of many.links.filter(each => each.from === 't:more')) {
      expect(linkSentence(many, link)).toMatch(/^\d+ more programs or tools: /);
    }
    // a flow into a "N more" node says what it holds, never "more"
    const toMore = many.links.find(
      link => link.to === more.id && !many.columns.flat().find(node => node.id === link.from)?.through,
    );
    if (toMore !== undefined)
      expect(linkSentence(many, toMore)).toContain(`to ${String(more.more)} more programs or tools`);
  });

  it('counts a ferret as read only when something of it is drawn, says "time" when idle is counted, and "at least" for what is left out beside "Other names"', () => {
    const pack = buildSankey(
      [
        { ferret: 'a', name: 'milo', rows: [row({ kind: 'build', command: 'test', target: 'bun', ms: MIN })] },
        { ferret: 'b', name: 'tess', rows: [] },
        { ferret: 'c', name: 'otto', rows: [row({ kind: 'idle', ms: MIN })] },
      ],
      all,
    );
    expect(pack.ferrets).toBe(2);
    expect(introLine(pack)).toContain('of time, 2 ferrets side by side');
    const plain = buildSankey(
      [{ ferret: 'a', name: 'milo', rows: [row({ kind: 'build', command: 'test', target: 'bun', ms: MIN })] }],
      all,
    );
    expect(introLine(plain)).toContain('of work and waiting');
    // a command left out beside an "Other names" cell is a floor, said in the left-out words; per ferret
    const left = withCommand(all, 'test', false);
    const floor = buildSankey(
      [
        {
          ferret: 'a',
          name: 'milo',
          rows: [
            row({ kind: 'build', command: 'test', target: 'bun', ms: 40 * MIN }),
            row({ kind: 'build', other: true, ms: MIN }),
          ],
        },
        { ferret: 'b', name: 'tess', rows: [row({ kind: 'build', command: 'lint', target: 'x', ms: MIN })] },
      ],
      left,
    );
    expect(leftOutLine(floor)).toContain('Tests at least 40 min');
    // the diagram adds the ferrets up and asks by the kind alone: tess's Lint sits beside milo's "Other names", so it is a floor there
    expect(col(floor, 2).find(node => node.name === 'Lint')?.floor).toBe(true);
    // the list asks per ferret: tess has no "Other names" cell, so her rows are exact
    const list = buildSankeyTree(
      [
        {
          ferret: 'a',
          name: 'milo',
          rows: [
            row({ kind: 'build', command: 'test', target: 'bun', ms: 40 * MIN }),
            row({ kind: 'build', other: true, ms: MIN }),
          ],
        },
        { ferret: 'b', name: 'tess', rows: [row({ kind: 'build', command: 'lint', target: 'x', ms: MIN })] },
      ],
      all,
    );
    expect(list.filter(each => each.name === 'Lint').every(each => each.floor === undefined)).toBe(true);
    expect(list.filter(each => each.name === 'Tests').every(each => each.floor === true)).toBe(true);
  });

  it('keeps every node inside the picture and every band with a width, for random closed graphs at 288, 358 and 1280', () => {
    let seed = 11;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const kinds = ['model', 'build', 'ci', 'command', 'sleep'] as const;
    for (let round = 0; round < 60; round += 1) {
      const rows = Array.from({ length: 5 + Math.floor(next() * 60) }, (_, n) =>
        row({
          kind: kinds[Math.floor(next() * kinds.length)] as (typeof kinds)[number],
          tool: `t${String(n % 45)}`,
          ms: 1_000 + Math.floor(next() * next() * 3_000_000),
        }),
      );
      const graph = one(rows);
      const crowded = Math.max(...graph.columns.map(column => column.length));
      for (const width of [288, 358, 1280]) {
        const phone = width < 560;
        const across = phone ? width : wantedAcross(graph, { lo: 320, hi: 640, biggest: 150, gap: 8 });
        const layout = layoutSankey(
          graph,
          phone ? 600 : width,
          across,
          phone ? 36 : 100,
          phone ? (crowded > 6 ? 10 : undefined) : 8,
        );
        for (const placed of layout.nodes) {
          expect(placed.b).toBeGreaterThanOrEqual(-0.001);
          expect(placed.b + placed.thickness).toBeLessThanOrEqual(across + 0.001);
          expect(placed.thickness).toBeGreaterThanOrEqual(NODE_MIN_PX);
        }
        // every band has a width: the scale is never squeezed to nothing
        expect(layout.scale).toBeGreaterThan(0);
        for (const link of layout.links) expect(link.thickness).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('shows a "N more" node in the list: opens the parents that fold, and every row above them', () => {
    const rows = Array.from({ length: 20 }, (_, n) =>
      row({ kind: 'command', tool: `tool${String(n).padStart(2, '0')}`, ms: 100 + n }),
    );
    const input: SankeyInput[] = [{ ferret: undefined, name: 'x', rows }];
    const closed = buildSankeyTree(input, all);
    expect(closed.some(each => each.more !== undefined && each.column === 3)).toBe(true);
    const foldedIds = (inputs: readonly SankeyInput[]): ReadonlySet<string> =>
      new Set(
        buildSankey(inputs, all)
          .columns.flat()
          .flatMap(node => node.members ?? [])
          .map(member => member.id),
      );
    // every folded id is visible after the tap: one ferret, one ferret with 20 more, and a pack
    const visible = (inputs: readonly SankeyInput[]): number => {
      const ids = foldedIds(inputs);
      const next = revealMore(inputs, all, ids, new Set(), new Set());
      const shown = buildSankeyTree(inputs, all, next.open, next.toggled);
      const seen = new Set(shown.map(each => each.id.slice(each.id.lastIndexOf('/') + 1)));
      expect(ids.size).toBeGreaterThan(0);
      return [...ids].filter(id => seen.has(id)).length - ids.size;
    };
    expect(visible(input)).toBe(0);
    const pack: SankeyInput[] = [
      { ferret: 'a', name: 'milo', rows },
      { ferret: 'b', name: 'tess', rows: rows.map(each => ({ ...each, ms: 1 })) },
    ];
    expect(visible(pack)).toBe(0);
    // thin programs under 3% the list does not fold, in a pack of ferrets of different sizes
    const thin: SankeyInput[] = [2.2, 1.3, 0.55, 0.3].map((k, at) => ({
      ferret: `f${String(at)}`,
      name: `n${String(at)}`,
      rows: [
        row({ kind: 'ci', waiting: true, command: 'ci', target: 'gh', ms: Math.round(42 * k * MIN) }),
        row({ kind: 'build', command: 'test', target: 'bun', ms: Math.round(17 * k * MIN) }),
        row({ kind: 'build', command: 'lint', target: 'biome', ms: Math.round(2 * k * MIN) }),
        row({ kind: 'command', tool: 'Read', ms: Math.round(3 * k * MIN) }),
        row({ kind: 'command', tool: 'Edit', ms: Math.round(4 * k * MIN) }),
        row({ kind: 'command', command: 'git', target: 'git', ms: Math.round(5 * k * MIN) }),
        row({ kind: 'model', ms: Math.round(30 * k * MIN) }),
      ],
    }));
    expect(visible(thin)).toBe(0);
    // a pack of 12: the list folds its ferrets too, and the levels above are opened
    const twelve: SankeyInput[] = Array.from({ length: 12 }, (_, at) => ({
      ferret: `f${String(at)}`,
      name: `n${String(at).padStart(2, '0')}`,
      rows: [
        row({ kind: 'ci', waiting: true, command: 'ci', target: 'gh', ms: (30 - at) * MIN }),
        ...Array.from({ length: 12 }, (_, n) =>
          row({ kind: 'command', tool: `prog${String(n)}`, ms: (n + 1) * MIN * (at + 1) }),
        ),
      ],
    }));
    expect(visible(twelve)).toBe(0);
    // nothing folded: nothing is opened
    expect(revealMore(input, all, new Set(), new Set(), new Set()).open.size).toBe(0);
  });

  it('says what it covers: the whole time, or only what was read so far, and how many ferrets of a pack are shown', () => {
    expect(scopeWords(false)).toBe('Covers the whole time, not the part you zoomed to.');
    expect(scopeWords(true)).toBe('Read so far, not the whole time.');
    expect(scopeWords(false, 6, 6)).toBe('Covers the whole time, not the part you zoomed to.');
    expect(scopeWords(true, 6, 9)).toBe('Read so far, not the whole time. Of the 9 ferrets, 6 are shown.');
  });

  it('joins what is too thin for a label into "N more", and keeps a lone thin node', () => {
    const graph = one(ROWS, all);
    // 3% of 6710 is 201: Tests (700) stays; type check (200) and commands (20) join one; of the programs bun (700) and gh (400) stay
    expect(names(graph, 2)).toEqual(['Tests', '2 more']);
    const types = col(graph, 2).find(node => node.more !== undefined);
    expect(types?.more).toBe(2);
    expect(types?.ms).toBe(220);
    expect(names(graph, 3)).toEqual(['bun', 'gh', '4 more']);
    const programs = col(graph, 3).at(-1);
    expect(programs?.more).toBe(4);
    expect(programs?.ms).toBe(290);
    // the invisible places of the programs that folded are one, and they come before the "N more"
    expect(
      col(graph, 2)
        .filter(node => node.through === true)
        .map(node => node.id),
    ).toEqual(['t:p:ci:gh', 't:more']);
    // two thin nodes and one more that is not: a single thin node is not folded into "1 more"
    const lone = one(
      [row({ kind: 'build', command: 'test', ms: 1000 }), row({ kind: 'command', tool: 'Read', ms: 5 })],
      all,
    );
    expect(names(lone, 3)).toEqual(['Read']);
    expect(col(lone, 3).some(node => node.more !== undefined)).toBe(false);
  });

  it('folds a crowded column into "N more" that opens, and loses no time', () => {
    const many = Array.from({ length: 20 }, (_, n) =>
      row({ kind: 'command', tool: `tool${String(n).padStart(2, '0')}`, ms: 100 + n }),
    );
    const folded = one(many);
    // every tool is a program with no type: the third column holds only invisible places, so it is not drawn
    expect(folded.words).toEqual(['Kind of work', 'Program or tool']);
    const column = col(folded, 3);
    expect(column.length).toBe(MAX_NODES);
    const more = column.at(-1);
    expect(more?.more).toBe(20 - (MAX_NODES - 1));
    expect(more?.name).toBe(`${String(20 - (MAX_NODES - 1))} more`);
    expect(column.reduce((sum, node) => sum + node.ms, 0)).toBe(folded.total);
    expect(folded.links.filter(link => link.to === 'more:3').length).toBe(1);
    expect(folded.links.find(link => link.to === 'more:3')?.from).toBe('k:command');
    // the node knows what it folds, largest first, so a sentence can name them
    expect(more?.members?.length).toBe(13);
    expect(more?.members?.[0]?.name).toBe('tool12');
    expect(more?.members?.reduce((sum, member) => sum + member.ms, 0)).toBe(more?.ms);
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
    expect(layout.scale).toBeGreaterThan(0);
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

  it('draws a flow that skips a column as one band: its first half ends where its second begins', () => {
    const skip = one([
      row({ kind: 'ci', command: 'ci', target: 'gh', ms: 10 * MIN }),
      row({ kind: 'build', command: 'test', target: 'bun', ms: 10 * MIN }),
    ]);
    const layout = layoutSankey(skip, 900, 360, 100);
    const place = layout.nodes.find(placed => placed.node.through === true);
    if (place === undefined) throw new Error('no through place');
    const into = layout.links.find(link => link.link.to === place.node.id);
    if (into === undefined) throw new Error('no flow into it');
    const path = ribbonPath(layout, into, false, { flow: 900, across: 360 });
    // it ends at the far edge of the invisible place, where the flow on begins
    expect(path).toContain(` ${String(place.a + NODE_BAR_PX)} `);
    const onward = layout.links.find(link => link.link.from === place.node.id);
    expect(
      ribbonPath(layout, onward as never, false, { flow: 900, across: 360 }).startsWith(
        `M ${String(place.a + NODE_BAR_PX)} `,
      ),
    ).toBe(true);
  });

  it('makes the picture as tall as the biggest band needs, within its bounds, and short for few nodes', () => {
    const many = one(
      Array.from({ length: 6 }, (_, n) => row({ kind: 'command', tool: `t${String(n)}`, ms: (n + 1) * 10 * MIN })),
    );
    const wanted = wantedAcross(many, { lo: 320, hi: 640, biggest: 150, gap: 8 });
    expect(wanted).toBeGreaterThanOrEqual(320);
    expect(wanted).toBeLessThanOrEqual(640);
    const layout = layoutSankey(many, 900, wanted, 100, 8);
    const biggest = Math.max(...layout.nodes.map(placed => placed.thickness));
    expect(biggest).toBeGreaterThanOrEqual(150 - 1);
    // one node is as short as the least allows
    const single = one([row({ kind: 'command', tool: 'x', ms: MIN })]);
    expect(wantedAcross(single, { lo: 320, hi: 640, biggest: 150, gap: 8 })).toBe(320);
    // a picture that would need more than the most stops at the most
    expect(wantedAcross(many, { lo: 100, hi: 200, biggest: 400, gap: 8 })).toBe(200);
    expect(wantedAcross(one([], startFilters()), { lo: 320, hi: 640, biggest: 150, gap: 8 })).toBe(320);
  });

  it('spreads labels apart without moving them more than it must, and keeps them inside', () => {
    // far apart: each at its node's middle
    expect(spreadLabels([20, 100], [28, 28], 200)).toEqual([6, 86]);
    // crowded: pushed down one after the other, never touching
    const crowded = spreadLabels([10, 12, 14], [28, 28, 28], 200);
    expect(crowded[1]).toBeGreaterThanOrEqual((crowded[0] as number) + 28);
    expect(crowded[2]).toBeGreaterThanOrEqual((crowded[1] as number) + 28);
    // at the end of the box: pushed back up, the first still not above the top
    const low = spreadLabels([190, 195, 199], [28, 28, 28], 200);
    expect((low[2] as number) + 28).toBeLessThanOrEqual(200);
    expect(low[0]).toBeGreaterThanOrEqual(0);
    expect(low[1]).toBeGreaterThanOrEqual((low[0] as number) + 28);
    expect(spreadLabels([], [], 100)).toEqual([]);
  });

  it('has a short word for every kind of work, only on the nodes that say a kind, and one line for the levels', () => {
    expect(SHORT_KIND_WORD.ci).toBe('CI');
    expect(Object.values(SHORT_KIND_WORD).every(word => word.length > 0 && word.length <= 8)).toBe(true);
    expect(shortKindWord({ name: KIND_WORD.model, kind: 'model' })).toBe('Model');
    expect(shortKindWord({ name: 'Tests', kind: 'build' })).toBeUndefined();
    expect(shortKindWord({ name: 'milo', kind: undefined })).toBeUndefined();
    expect(levelsLine({ words: ['Kind of work', 'Type of command', 'Program or tool'] })).toBe(
      'Top to bottom: kind of work, type of command, program or tool.',
    );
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

  it('gives every node room for its name and its figures, and keeps the last one a tail of room', () => {
    const crowded = one(
      Array.from({ length: 9 }, (_, n) =>
        row({ kind: 'command', tool: `tool${String(n)}`, ms: n === 0 ? 1_000_000 : 100 }),
      ),
      all,
    );
    const layout = layoutSankey(crowded, 640, 400);
    const last = layout.nodes.filter(placed => placed.node.column === 3).sort((a, b) => a.b - b.b);
    for (const [at, placed] of last.entries()) {
      const next = last[at + 1];
      if (next !== undefined) expect(next.b - placed.b).toBeGreaterThanOrEqual(NODE_MIN_PX + NODE_GAP_PX);
    }
    const bottom = last.at(-1);
    expect((bottom?.b ?? 0) + (bottom?.thickness ?? 0)).toBeLessThanOrEqual(400);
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

  it('draws a name only where it fits, when it may not be cut', () => {
    const figures = '3 h 33 min · 45%';
    expect(fitLabel('Waiting for another ferret', figures, 80, 20, false)).toBeUndefined();
    expect(fitLabel('Sleep', figures, 80, 20, false)).toEqual({ name: 'Sleep' });
  });

  it('gives neighbours different shades, by wide steps', () => {
    for (let at = 0; at < 12; at += 1) expect(Math.abs(shadeOf(at) - shadeOf(at + 1))).toBeGreaterThanOrEqual(16);
    expect(shadeOf(4)).toBe(shadeOf(0));
  });

  it('says a time in whole minutes from five minutes up, and under half a second as "under 1 s"', () => {
    expect(duration(6.4 * MIN)).toBe('6 min');
    expect(duration(4.4 * MIN)).toBe('4.4 min');
    expect(duration(40 * MIN)).toBe('40 min');
    expect(duration(59.6 * MIN)).toBe('1 h');
    expect(duration(300)).toBe('under 1 s');
    expect(duration(40_000)).toBe('40 s');
  });

  it('says "at least" for what is named under a kind that has an "Other names" cell, and keeps the rest exact', () => {
    const graph = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: 10 * MIN }),
      row({ kind: 'build', other: true, ms: 2 * MIN }),
      row({ kind: 'ci', command: 'ci', target: 'gh', ms: 5 * MIN }),
    ]);
    const find = (column: number, name: string) => col(graph, column).find(node => node.name === name) as SankeyNode;
    expect(find(1, 'Builds and tests here').floor).toBeUndefined();
    expect(find(2, 'Tests').floor).toBe(true);
    expect(find(3, 'bun').floor).toBe(true);
    expect(find(3, 'Other names').floor).toBeUndefined();
    expect(find(3, 'gh').floor).toBeUndefined();
    expect(figuresOf(graph, find(2, 'Tests'))).toBe('at least 10 min · 59%');
    expect(figuresOf(graph, find(1, 'Waiting for CI'))).toBe('5 min · 29%');
    expect(nodeSentence(graph, find(2, 'Tests'))).toContain('Tests: at least 10 min, 59%.');
    expect(atLeast({})).toBe('');
    // the list says it on the same rows
    const rows = buildSankeyTree(
      [
        {
          ferret: undefined,
          name: 'x',
          rows: [
            row({ kind: 'build', command: 'test', target: 'bun', ms: MIN }),
            row({ kind: 'build', other: true, ms: MIN }),
          ],
        },
      ],
      all,
      new Set(),
      new Set(['/k:build/w:build:c:test']),
    );
    expect(rows.filter(each => each.floor === true).map(each => each.name)).toEqual(['Tests', 'bun']);
    // a type or a program adds up both waiting states, so an "Other names" cell makes the names of its KIND a floor, whichever state they were in
    const mixed = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: MIN, waiting: true }),
      row({ kind: 'build', other: true, ms: MIN }),
    ]);
    expect(col(mixed, 2).find(node => node.name === 'Tests')?.floor).toBe(true);
    // a node is a floor once any cell in it is
    const either = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: MIN, waiting: true }),
      row({ kind: 'build', command: 'test', target: 'bun', ms: MIN }),
      row({ kind: 'build', other: true, ms: MIN }),
    ]);
    expect(col(either, 2).find(node => node.name === 'Tests')?.floor).toBe(true);
    // an "Other names" cell that is left out makes nothing a floor
    const gone = one(
      [row({ kind: 'build', command: 'test', target: 'bun', ms: MIN }), row({ kind: 'build', other: true, ms: MIN })],
      withKind(all, 'idle', false),
    );
    expect(col(gone, 2).find(node => node.name === 'Tests')?.floor).toBe(true);
    const notCounted = one(
      [row({ kind: 'build', command: 'test', target: 'bun', ms: MIN }), row({ kind: 'build', other: true, ms: MIN })],
      { kinds: new Set(['build']), commands: new Set() },
    );
    expect(notCounted.total).toBe(0);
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

  it('lights only the picked share of a node: a ferret picked lights its own part of a band, not the whole band', () => {
    const trace = traceOf(graph, { node: 'f:a' });
    expect(trace.ms).toBe(56 * MIN);
    // the build kind carries 49 min, 40 of them milo's
    expect(trace.nodes.get('k:build')).toBe(40 * MIN);
    expect(trace.nodes.get('w:build:c:test')).toBe(40 * MIN);
    expect(trace.nodes.get('p:build:bun')).toBe(40 * MIN);
    expect(trace.links.get('k:build>w:build:c:test')).toBe(40 * MIN);
    // the other ferret is not lit
    expect(trace.nodes.has('f:b')).toBe(false);
    expect(trace.nodes.get('f:a')).toBe(56 * MIN);
  });

  it('lights all of a node that is the whole path, going back to the ferrets and on to the program', () => {
    const trace = traceOf(graph, { node: 'k:build' });
    expect(trace.ms).toBe(49 * MIN);
    expect(trace.nodes.get('f:a')).toBe(40 * MIN);
    expect(trace.nodes.get('f:b')).toBe(9 * MIN);
    expect(trace.nodes.get('p:build:bun')).toBe(49 * MIN);
    expect(trace.links.get('f:a>k:build')).toBe(40 * MIN);
    expect(trace.nodes.has('k:model')).toBe(false);
    expect(trace.links.has('f:a>k:ci')).toBe(false);
  });

  it('lights only the picked share of a flow: the cells that run through it', () => {
    const key = linkKey({ from: 'f:a', to: 'k:build' });
    const trace = traceOf(graph, { link: key });
    expect(trace.ms).toBe(40 * MIN);
    expect(trace.nodes.get('k:build')).toBe(40 * MIN);
    expect(trace.nodes.get('p:build:bun')).toBe(40 * MIN);
    expect(trace.nodes.has('f:b')).toBe(false);
    expect(trace.nodes.has('k:ci')).toBe(false);
    // a flow that is not in the picture lights nothing
    expect(traceOf(graph, { link: 'x>y' })).toEqual({ nodes: new Map(), links: new Map(), ms: 0 });
    expect(traceOf(graph, { node: 'gone' }).ms).toBe(0);
  });

  it('adds up in every column to the picked time, less what ends early, over random sums', () => {
    let seed = 11;
    const next = (below: number): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed % below;
    };
    const KINDS = ['model', 'build', 'ci', 'command', 'sleep', 'you'] as const;
    const COMMANDS = ['test', 'typecheck', 'lint', 'git', 'ci', undefined, undefined] as const;
    const TOOLS = ['Read', 'Edit', 'Bash', undefined] as const;
    const TARGETS = ['bun', 'tsc', 'gh', 'git', undefined] as const;
    for (let round = 0; round < 40; round += 1) {
      const lanes = Array.from({ length: 1 + next(4) }, (_, lane) => ({
        ferret: `f${String(lane)}`,
        name: `ferret${String(lane)}`,
        rows: Array.from({ length: 4 + next(30) }, () => {
          const command = COMMANDS[next(COMMANDS.length)];
          const tool = TOOLS[next(TOOLS.length)];
          const target = TARGETS[next(TARGETS.length)];
          return row({
            kind: KINDS[next(KINDS.length)] as (typeof KINDS)[number],
            ms: 1 + next(900) * 1000,
            waiting: next(2) === 0,
            ...(command === undefined ? {} : { command }),
            ...(tool === undefined ? {} : { tool }),
            ...(target === undefined ? {} : { target }),
          });
        }),
      }));
      const random = buildSankey(
        lanes.map(lane => ({ ...lane, ferret: lanes.length === 1 ? undefined : lane.ferret })),
        all,
        new Set(round % 2 === 0 ? [] : [1, 2, 3]),
      );
      for (const [index, column] of random.columns.entries())
        for (const pickNode of column) {
          const trace = traceOf(random, { node: pickNode.id });
          expect(trace.ms).toBe(pickNode.ms);
          for (const [at, each] of random.columns.entries()) {
            const lit = each.reduce((sum, candidate) => sum + (trace.nodes.get(candidate.id) ?? 0), 0);
            expect(lit).toBeLessThanOrEqual(trace.ms);
            // the columns before and the one it stands in are lit by all of it
            if (at <= index) expect(lit).toBe(trace.ms);
          }
          for (const [key, lit] of trace.links) {
            const link = random.links.find(each => linkKey(each) === key);
            expect(lit).toBeLessThanOrEqual(link?.ms ?? 0);
          }
        }
    }
  });

  it('says a node in words: its share, who spent it, where it went, the program that ran most', () => {
    expect(nodeSentence(graph, node('w:build:c:test'))).toBe(
      'Tests: 49 min, 75%. milo 40 min, tess 9 min. All of it ran bun.',
    );
    expect(nodeSentence(graph, node('k:build'))).toBe(
      'Builds and tests here: 49 min, 75%. milo 40 min, tess 9 min. Tests 49 min. All of it ran bun.',
    );
    // a ferret says where its time went, three at most and how many more with their time, and the program that ran most
    expect(nodeSentence(graph, node('f:a'))).toBe(
      'milo: 56 min, 86%. Builds and tests here 40 min, Waiting for CI 10 min, Model thinking 5 min, 1 more 1 min. Most used program: bun.',
    );
    // what ends here is said, and one ferret is named alone
    expect(nodeSentence(graph, node('k:model'))).toBe('Model thinking: 5 min, 8%. Only milo. 5 min ends here.');
    // a flow through an invisible place goes to the program after it
    expect(nodeSentence(graph, node('k:ci'))).toBe(
      'Waiting for CI: 10 min, 15%. Only milo. gh 10 min. All of it ran gh.',
    );
  });

  it('says a node over one ferret without a who', () => {
    const single = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: 6 * MIN }),
      row({ kind: 'ci', command: 'ci', target: 'gh', ms: 4 * MIN }),
    ]);
    const tests = col(single, 2).find(each => each.name === 'Tests') as SankeyNode;
    expect(nodeSentence(single, tests)).toBe('Tests: 6 min, 60%. All of it ran bun.');
    // a node whose time flows on in parts says the one that ran most
    const split = one([
      row({ kind: 'build', command: 'test', target: 'bun', ms: 90_000 }),
      row({ kind: 'build', command: 'test', target: 'node', ms: 30_000 }),
    ]);
    expect(nodeSentence(split, col(split, 2)[0] as SankeyNode)).toBe('Tests: 2 min, 100%. Most used program: bun.');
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
    expect(nodeSentence(four, col(four, 2)[0] as SankeyNode)).toContain('a 4 min, b 3 min, c 2 min, 1 more 1 min.');
  });

  it('says a "N more" node by what is in it, a flow in words, and nothing for what is no longer there', () => {
    const many = Array.from({ length: 20 }, (_, n) =>
      row({ kind: 'command', tool: `tool${String(n).padStart(2, '0')}`, ms: 100 + n }),
    );
    const folded = one(many);
    const more = col(folded, 3).at(-1) as SankeyNode;
    const said = nodeSentence(folded, more);
    expect(said.startsWith('13 more programs or tools, ')).toBe(true);
    expect(said).toContain(': tool12 under 1 s, tool11 under 1 s, tool10 under 1 s and 10 others.');
    expect(linkSentence(graph, { from: 'k:build', to: 'w:build:c:test', ms: 49 * MIN })).toBe(
      'Builds and tests here to Tests: 49 min, 75%.',
    );
    // a flow into an invisible place is said as the flow to the program after it
    expect(linkSentence(graph, { from: 'k:ci', to: 't:p:ci:gh', ms: 10 * MIN })).toBe(
      'Waiting for CI to gh: 10 min, 15%.',
    );
    expect(linkSentence(graph, { from: 'x', to: 'y', ms: MIN })).toBe(' to : 1 min, 2%.');
    expect(pickSentence(graph, { node: 'k:model' })).toBe(nodeSentence(graph, node('k:model')));
    expect(pickSentence(graph, { node: 'gone' })).toBeUndefined();
    expect(pickSentence(graph, { link: 'f:a>k:model' })).toContain('milo to Model thinking');
    expect(pickSentence(graph, { link: 'x>y' })).toBeUndefined();
  });
});

describe('the list over one ferret and over a pack', () => {
  const single = [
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
