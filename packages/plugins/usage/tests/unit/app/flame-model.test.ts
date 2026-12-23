import { describe, expect, it } from 'bun:test';
import {
  buildAddedUp,
  buildBeside,
  buildInOrder,
  buildPackAddedUp,
  frameIdsOfRow,
  groupIsFloor,
  keepLaneNames,
  keepNames,
  chainOf,
  commandsPresent,
  CUT_PX,
  MAX_MARKS,
  cutWords,
  foldedReadout,
  frameReadout,
  layoutFrames,
  makeAxis,
  MIN_FRAME_PX,
  pathOf,
  percentOf,
  programOf,
  searchFrames,
  startFilters,
  toneOf,
  topFrames,
  viewOf,
  withCommand,
  withKind,
  isLeftOut,
  type FlameTree,
} from '../../../app/features/time/flame-model.ts';
import type { TimeSpan } from '../../../contract/index.ts';
import { timePack } from './support/time-pack.ts';
import { breakdownOfSpans, richSpans } from './support/time-rich.ts';
import { timeAnalysis } from './support/time-analysis.ts';

const min = (minutes: number): number => Math.round(minutes * 60_000);
const whole = (wall: number) => ({ from: 0, to: wall });
const none = { kinds: new Set<never>(), commands: new Set<string>() };

const span = (kind: TimeSpan['kind'], from: number, to: number, extra: Partial<TimeSpan> = {}): TimeSpan => ({
  kind,
  waiting: kind === 'idle' || kind === 'you' || kind === 'ci' || kind === 'none',
  from,
  to,
  ...extra,
});

const names = (tree: FlameTree): string[] => tree.frames.map(frame => `${'.'.repeat(frame.depth)}${frame.name}`);

describe('the filters', () => {
  it('start with idle and nothing recorded left out, and a tick flips one kind or one command word', () => {
    const left = startFilters();
    expect([...left.kinds].sort()).toEqual(['idle', 'none']);
    expect(isLeftOut(left, { kind: 'idle' })).toBe(true);
    expect(isLeftOut(left, { kind: 'model' })).toBe(false);
    const more = withKind(withKind(left, 'model', false), 'idle', true);
    expect([...more.kinds].sort()).toEqual(['model', 'none']);
    expect([...left.kinds].sort()).toEqual(['idle', 'none']);
    const cmd = withCommand(left, 'git', false);
    expect(isLeftOut(cmd, { kind: 'command', command: 'git' })).toBe(true);
    expect(isLeftOut(cmd, { kind: 'command', command: 'test' })).toBe(false);
    expect(withCommand(cmd, 'git', true).commands.size).toBe(0);
  });
});

describe('the tree in order', () => {
  const analysis = timeAnalysis();
  const wall = analysis.wallMs;

  it('is turn > kind of work > the command or tool, and adds up to the time kept', () => {
    const tree = buildInOrder(analysis.main, none, whole(wall));
    expect(tree.total).toBe(wall);
    expect(tree.leftOutMs).toBe(0);
    expect(tree.cuts).toEqual([]);
    const text = names(tree);
    expect(text).toContain('Turn 1');
    expect(text).toContain('.Model thinking');
    // a call is a frame under its kind of work, named as Time names it
    expect(text).toContain('..Read time.ts');
    expect(text).toContain('..Tests (bun)');
    // the wait for the person has no turn: it is a frame at the top, named by its kind
    expect(text).toContain('Waiting for you');
    for (const id of tree.roots) {
      const root = tree.byId.get(id);
      const held = (root?.children ?? []).reduce((sum, child) => sum + (tree.byId.get(child)?.ms ?? 0), 0);
      if (root !== undefined && root.children.length > 0) expect(held).toBe(root.ms);
    }
    expect(tree.roots.reduce((sum, id) => sum + (tree.byId.get(id)?.ms ?? 0), 0)).toBe(tree.total);
  });

  it('marks a failed call, a waiting run, and counts what it holds', () => {
    const tree = buildInOrder(analysis.main, none, whole(wall));
    const failed = tree.frames.filter(frame => frame.failed > 0);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.filter(frame => frame.role !== 'turn').every(frame => frame.kind === 'build')).toBe(true);
    const ci = tree.frames.find(frame => frame.kind === 'ci' && frame.role === 'kind');
    expect(ci?.waiting).toBe(true);
    const turn = tree.frames.find(frame => frame.role === 'turn');
    expect(turn?.waiting).toBe(false);
    expect(turn?.count).toBeGreaterThan(0);
    const read = tree.frames.find(frame => frame.name === 'Read time.ts');
    expect(read?.offset).toBe(4_000);
    expect(read?.self).toBe(read?.ms);
  });

  it('cuts out what is left out, merges touching stretches into one cut and says how much', () => {
    const tree = buildInOrder(
      analysis.main,
      { kinds: new Set(['you', 'ci']), commands: new Set<string>() },
      whole(wall),
    );
    expect(tree.leftOutMs).toBe(min(38) + min(26) + min(24));
    expect(tree.cuts.map(cut => cut.ms)).toEqual([min(38), min(26), min(24)]);
    expect(tree.cuts[0]?.by).toEqual([{ kind: 'you', ms: min(38) }]);
    expect(tree.total).toBe(wall - tree.leftOutMs);
    expect(tree.frames.some(frame => frame.kind === 'ci')).toBe(false);
    const joined = buildInOrder(
      [span('idle', 0, 10), span('none', 10, 25), span('model', 25, 40, { turn: 1 })],
      startFilters(),
      whole(40),
    );
    expect(joined.cuts).toHaveLength(1);
    expect(joined.cuts[0]).toMatchObject({ from: 0, to: 25, ms: 25 });
    expect(joined.cuts[0]?.by).toEqual([
      { kind: 'none', ms: 15 },
      { kind: 'idle', ms: 10 },
    ]);
  });

  it('leaves out a command word of one kind but keeps the rest of that kind', () => {
    const spans = [
      span('build', 0, 10, { turn: 1, tool: 'Bash', target: 'bun', command: 'test' }),
      span('build', 10, 30, { turn: 1, tool: 'Bash', target: 'bun', command: 'build' }),
    ];
    const tree = buildInOrder(spans, withCommand(none, 'test', false), whole(30));
    expect(tree.total).toBe(20);
    expect(tree.leftOutMs).toBe(10);
    expect(names(tree)).toEqual(['Turn 1', '.Builds and tests here', '..Build (bun)']);
  });

  it('clips what it counts to the window, keeps a request or a gap as the kind frame itself and a folded span as a count', () => {
    const spans = [
      span('model', 0, 100, { turn: 1 }),
      span('command', 100, 160, { turn: 1, folded: 7 }),
      span('model', 160, 200, { turn: 1 }),
      span('idle', 200, 260),
    ];
    const tree = buildInOrder(spans, none, { from: 50, to: 180 });
    expect(tree.total).toBe(130);
    expect(tree.from).toBe(50);
    expect(tree.to).toBe(180);
    // told the whole timeline, the tree's extent is that, so a window inside it is a zoom
    const zoomed = buildInOrder(spans, none, { from: 50, to: 180 }, { from: 0, to: 260 });
    expect([zoomed.from, zoomed.to]).toEqual([0, 260]);
    expect(chainOf(zoomed, { lo: 50, hi: 180 }).length).toBe(1);
    const folded = tree.frames.find(frame => frame.folded === 7);
    expect(folded?.name).toBe('7 short stretches');
    expect(folded?.count).toBe(7);
    const model = tree.frames.find(frame => frame.kind === 'model' && frame.role === 'kind');
    expect(model?.children).toEqual([]);
    expect(buildInOrder(spans, none, { from: 500, to: 600 }).frames).toEqual([]);
  });

  it('starts a new frame when the turn changes or something not drawn comes between', () => {
    const spans = [
      span('model', 0, 10, { turn: 1 }),
      span('model', 10, 20, { turn: 1 }),
      span('model', 20, 30, { turn: 2 }),
      span('model', 40, 50, { turn: 2 }),
      span('ci', 50, 60),
      span('ci', 60, 70),
      span('model', 70, 80, { turn: 0 }),
    ];
    const tree = buildInOrder(spans, none, whole(80));
    expect(tree.roots.map(id => tree.byId.get(id)?.name)).toEqual([
      'Turn 1',
      'Turn 2',
      'Turn 2',
      'Waiting for CI',
      'Waiting for CI',
      'Model thinking',
    ]);
    // two touching spans of one run are one kind frame
    expect(tree.byId.get(tree.roots[0] as string)?.children).toHaveLength(1);
  });

  it('keeps a waiting run and a working run of one kind apart', () => {
    const spans = [
      span('command', 0, 10, { turn: 1, tool: 'Read', target: 'a.ts' }),
      { ...span('command', 10, 20, { turn: 1, tool: 'Bash', target: 'ls' }), waiting: true },
    ];
    const tree = buildInOrder(spans, none, whole(20));
    expect(tree.byId.get(tree.roots[0] as string)?.children).toHaveLength(2);
  });
});

describe('in order, a call named as its kind says what it ran', () => {
  it('has gh under Waiting for CI, not Waiting for CI under Waiting for CI', () => {
    const tree = buildInOrder(
      [span('ci', 0, 60_000, { turn: 1, tool: 'Bash', target: 'gh', command: 'ci' })],
      none,
      whole(60_000),
    );
    expect(tree.frames.map(frame => frame.name)).toEqual(['Turn 1', 'Waiting for CI', 'gh']);
  });
});

describe('the two trees hold the same time', () => {
  it('in order and added up, from the same spans, add up to the same whole', () => {
    const { main, wall } = richSpans();
    const order = buildInOrder(main, none, whole(wall));
    const added = buildAddedUp(breakdownOfSpans(main), none);
    expect(order.total).toBe(wall);
    expect(added.total).toBe(wall);
  });
});

describe('a thumb needs wider bars', () => {
  it('folds the bars under the given width into one, and draws them apart at the default', () => {
    const spans = Array.from({ length: 20 }, (_, n) =>
      span('command', n * 5, n * 5 + 5, { turn: 1, tool: 'Read', target: `f${String(n)}.ts` }),
    );
    const tree = buildInOrder(spans, none, whole(100));
    const axis = makeAxis(0, 100, [], 100);
    const kinds = (px?: number) => layoutFrames(tree, { lo: 0, hi: 100 }, axis, px).filter(rect => rect.depth === 2);
    expect(kinds().length).toBe(20);
    // a group closes once it is wide enough to be told from its neighbours (here 48 px): twenty bars of 5 px are two groups of ten
    const folded = kinds(12);
    expect(folded).toHaveLength(2);
    expect(folded.map(rect => rect.folded?.ids.length)).toEqual([10, 10]);
  });
});

describe('a tap on a "+N" always shows more', () => {
  // The rule, not five examples: a drawn bar that says "zoom in" must change what is drawn when it is zoomed to. Every group of thin bars,
  // opened, is drawn as several bars (or groups that are each smaller), whatever the number of steps and the width of the chart.
  const opensToMore = (tree: FlameTree, width: number, minPx: number | undefined, wall: number): number => {
    const axis = makeAxis(0, wall, [], width);
    const drawn = layoutFrames(tree, { lo: 0, hi: wall }, axis, minPx);
    let groups = 0;
    for (const rect of drawn) {
      if (rect.folded === undefined) continue;
      groups += 1;
      const view = { lo: rect.folded.from, hi: rect.folded.to };
      const zoomed = layoutFrames(tree, view, makeAxis(view.lo, view.hi, [], width), minPx).filter(
        each => each.depth === rect.depth,
      );
      expect(zoomed.length).toBeGreaterThan(1);
      for (const each of zoomed)
        if (each.folded !== undefined) expect(each.folded.ids.length).toBeLessThan(rect.folded.ids.length);
    }
    return groups;
  };
  const steps = (count: number) =>
    Array.from({ length: count }, (_, n) =>
      span('command', n * 20_000, n * 20_000 + 20_000, { turn: 1, tool: 'Read', target: `f${String(n)}.ts` }),
    );

  it.each([
    [100, 370, 12],
    [200, 370, 12],
    [300, 370, 12],
    [700, 1036, undefined],
  ])('in order: %i short steps in one turn at %i px', (count, width, minPx) => {
    const wall = count * 20_000;
    const tree = buildInOrder(steps(count), none, whole(wall));
    expect(opensToMore(tree, width, minPx, wall)).toBeGreaterThan(1);
  });

  it('added up: sixty names of one kind at 370 px', () => {
    const rows = Array.from({ length: 60 }, (_, n) => ({
      kind: 'build' as const,
      waiting: false,
      tool: 'Bash',
      command: 'test' as const,
      target: `prog${String(n)}`,
      ms: 1_000 + n,
      count: 1,
    }));
    const tree = buildAddedUp(rows, none);
    expect(opensToMore(tree, 370, 12, tree.to)).toBeGreaterThan(0);
  });
});

describe('the program under what ran', () => {
  const cell = (extra: Record<string, unknown>) => ({
    kind: 'command' as const,
    waiting: false,
    ms: 1,
    count: 1,
    ...extra,
  });
  it('stops at the tool for a file name, and says a name that its parent already says once', () => {
    expect(programOf(cell({ tool: 'Read', target: 'file-12.ts' }), 'Read')).toBeUndefined();
    expect(programOf(cell({ tool: 'Bash', command: 'test', target: 'bun' }), 'Tests')).toBe('bun');
    expect(programOf(cell({ tool: 'Bash', command: 'typecheck', target: 'tsc' }), 'Type check')).toBe('tsc');
    expect(programOf(cell({ tool: 'Bash', command: 'sleep', target: 'sleep' }), 'Sleep')).toBeUndefined();
    expect(programOf(cell({ tool: 'Bash', command: 'git', target: 'GIT' }), 'Git')).toBeUndefined();
    expect(programOf(cell({ other: true, target: 'x' }), 'Other names')).toBeUndefined();
    expect(programOf(cell({ tool: 'Bash' }), 'Commands')).toBeUndefined();
  });
});

describe('the tree added up', () => {
  const analysis = timeAnalysis();
  const rows = analysis.breakdown ?? [];

  it('is kind > what ran > its short name, widest first, and adds up to the exact sum', () => {
    const tree = buildAddedUp(rows, none);
    expect(tree.total).toBe(analysis.wallMs);
    expect(tree.from).toBe(0);
    expect(tree.to).toBe(analysis.wallMs);
    const widths = tree.roots.map(id => tree.byId.get(id)?.ms ?? 0);
    expect(widths).toEqual([...widths].sort((a, b) => b - a));
    const text = names(tree);
    expect(text).toContain('Builds and tests here');
    expect(text).toContain('.Tests');
    expect(text).toContain('..bun');
    expect(text).toContain('.Read');
    const test = tree.frames.find(frame => frame.name === 'Tests');
    expect(test?.count).toBe(2);
    // the cells of a frame sit end to end inside it
    for (const frame of tree.frames) {
      const kids = frame.children.map(id => tree.byId.get(id) as NonNullable<ReturnType<FlameTree['byId']['get']>>);
      let at = frame.from;
      for (const kid of kids) {
        expect(kid.from).toBe(at);
        at = kid.to;
      }
      expect(at).toBeLessThanOrEqual(frame.to);
    }
  });

  it('leaves a kind or a command word out and says how much', () => {
    const tree = buildAddedUp(rows, withKind(none, 'you', false));
    expect(tree.leftOutMs).toBe(min(38));
    expect(tree.total).toBe(analysis.wallMs - min(38));
    const test = buildAddedUp(rows, withCommand(none, 'test', false));
    expect(test.frames.some(frame => frame.name === 'Tests')).toBe(false);
  });

  it('names a shell tool "Commands", an other-cell "Other names", and a request or gap has no second level', () => {
    const tree = buildAddedUp(
      [
        { kind: 'command', waiting: false, tool: 'Bash', target: 'ls', ms: 10, count: 2 },
        { kind: 'command', waiting: false, tool: 'Bash', target: 'ls', ms: 5, count: 1 },
        { kind: 'command', waiting: false, tool: 'Edit', ms: 4, count: 1 },
        { kind: 'command', waiting: false, other: true, ms: 3, count: 9 },
        { kind: 'model', waiting: false, ms: 20, count: 4 },
      ],
      none,
    );
    expect(names(tree)).toEqual([
      'Other commands and tools',
      '.Commands',
      '..ls',
      '.Edit',
      '.Other names',
      'Model thinking',
    ]);
    const ls = tree.frames.find(frame => frame.name === 'ls');
    expect(ls).toMatchObject({ ms: 15, count: 3 });
    expect(tree.frames.find(frame => frame.name === 'Other names')?.role).toBe('other');
    expect(tree.frames.find(frame => frame.name === 'Model thinking')?.children).toEqual([]);
  });

  it('puts the ferret on top in a pack, widest first, and skips a lane that sent no sum or has nothing shown', () => {
    const pack = timePack();
    const lanes = pack.lanes.map((lane, index) => {
      const { breakdown: _kept, ...without } = lane;
      return index === 0 ? without : lane;
    });
    const tree = buildPackAddedUp(lanes, none);
    expect(tree.frames.filter(frame => frame.role === 'ferret').length).toBe(lanes.length - 1);
    const tops = tree.roots.map(id => tree.byId.get(id)?.ms ?? 0);
    expect(tops).toEqual([...tops].sort((a, b) => b - a));
    expect(tree.total).toBe(tops.reduce((sum, ms) => sum + ms, 0));
    const first = tree.byId.get(tree.roots[0] as string);
    expect(first?.children.length).toBeGreaterThan(0);
    expect(tree.byId.get(first?.children[0] as string)?.depth).toBe(1);
    const nothing = buildPackAddedUp(pack.lanes, { kinds: new Set(['model', 'ferret']), commands: new Set<string>() });
    expect(nothing.frames).toEqual([]);
    expect(nothing.leftOutMs).toBeGreaterThan(0);
  });

  it('lists the command words that appear, in the order they are read', () => {
    expect(commandsPresent(rows)).toEqual(['git', 'test', 'ci']);
    expect(commandsPresent([{ command: 'git' }, { command: undefined }, { command: 'build' }])).toEqual([
      'build',
      'git',
    ]);
  });
});

describe('the axis', () => {
  const cuts = [
    { from: 100, to: 400, ms: 300, by: [{ kind: 'idle' as const, ms: 300 }] },
    { from: 600, to: 601, ms: 1, by: [{ kind: 'none' as const, ms: 1 }] },
  ];

  it('gives the time kept the whole width, a thin mark to each wide cut and none to a cut too thin', () => {
    const axis = makeAxis(0, 1_000, cuts, 700);
    expect(axis.marks).toHaveLength(1);
    expect(axis.marks[0]?.cut).toBe(cuts[0]);
    expect(axis.unmarked).toEqual({ count: 1, ms: 1 });
    expect(axis.length).toBeCloseTo(700, 5);
    // 700 px minus the mark, over the 699 ms kept and drawn
    const scale = (700 - CUT_PX) / 699;
    expect(axis.x(100)).toBeCloseTo(100 * scale, 5);
    expect(axis.x(250)).toBeCloseTo(100 * scale, 5);
    expect(axis.x(400)).toBeCloseTo(100 * scale + CUT_PX, 5);
    expect(axis.x(1_000)).toBeCloseTo(700, 5);
    expect(axis.x(-5)).toBe(0);
    expect(axis.x(5_000)).toBe(axis.length);
    expect(axis.x(600.5)).toBeCloseTo(axis.x(600), 5);
  });

  it('never runs backwards and turns a pixel back into the time it shows', () => {
    const axis = makeAxis(0, 1_000, cuts, 700);
    let last = -1;
    for (let t = 0; t <= 1_000; t += 10) {
      const x = axis.x(t);
      expect(x).toBeGreaterThanOrEqual(last);
      last = x;
    }
    expect(axis.t(0)).toBe(0);
    expect(axis.t(-3)).toBe(0);
    expect(axis.t(50 * ((700 - CUT_PX) / 699))).toBeCloseTo(50, 3);
    expect(axis.t(axis.x(800))).toBeCloseTo(800, 3);
    expect(axis.t(axis.x(250))).toBeCloseTo(100, 6);
    expect(axis.t(10_000)).toBe(1_000);
  });

  it('marks only the largest few cuts, so sixty small gaps are not sixty marks', () => {
    const many = Array.from({ length: 30 }, (_, n) => ({
      from: n * 100 + 10,
      to: n * 100 + 10 + 30 + n,
      ms: 30 + n,
      by: [{ kind: 'idle' as const, ms: 30 + n }],
    }));
    const axis = makeAxis(0, 3_000, many, 900);
    expect(axis.marks.length).toBe(MAX_MARKS);
    // the thickest are the ones marked, and the rest are counted as too thin
    expect(Math.min(...axis.marks.map(mark => mark.cut.ms))).toBe(30 + 18);
    expect(axis.unmarked.count).toBe(30 - MAX_MARKS);
    expect(axis.length).toBeCloseTo(900, 5);
  });

  it('is a straight line with no cuts, and clips a cut to the view', () => {
    const plain = makeAxis(0, 200, [], 400);
    expect(plain.x(100)).toBe(200);
    expect(plain.marks).toEqual([]);
    const clipped = makeAxis(150, 500, cuts, 350);
    expect(clipped.marks).toHaveLength(1);
    expect(clipped.x(150)).toBe(0);
    expect(clipped.x(400)).toBeCloseTo(CUT_PX, 5);
    const outside = makeAxis(700, 800, cuts, 100);
    expect(outside.marks).toEqual([]);
    expect(outside.length).toBeCloseTo(100, 5);
    expect(makeAxis(5, 5, [], 100).length).toBeGreaterThan(0);
  });

  it('says what a cut is in words: the biggest kind, and how many more', () => {
    expect(cutWords({ from: 0, to: 1, ms: 300_000, by: [{ kind: 'idle', ms: 300_000 }] })).toBe('5 min idle, left out');
    expect(cutWords({ from: 0, to: 9, ms: 90_000, by: [] })).toBe('1.5 min left out');
    expect(
      cutWords({
        from: 0,
        to: 1,
        ms: 3_600_000,
        by: [
          { kind: 'idle', ms: 3_000_000 },
          { kind: 'none', ms: 600_000 },
        ],
      }),
    ).toBe('1 h left out (mostly idle, and 1 more kind)');
    expect(
      cutWords({
        from: 0,
        to: 1,
        ms: 60_000,
        by: [
          { kind: 'build', ms: 30_000 },
          { kind: 'ci', ms: 20_000 },
          { kind: 'you', ms: 10_000 },
        ],
      }),
    ).toBe('1 min left out (mostly builds and tests, and 2 more kinds)');
  });
});

describe('the layout, the zoom and the search', () => {
  const analysis = timeAnalysis();
  const tree = buildInOrder(analysis.main, none, whole(analysis.wallMs));
  const everything = { lo: tree.from, hi: tree.to };

  it('lays every frame out on the whole width, a child inside its parent', () => {
    const axis = makeAxis(everything.lo, everything.hi, [], 1_000);
    const rects = layoutFrames(tree, everything, axis);
    const by = new Map(rects.map(rect => [rect.id, rect]));
    for (const rect of rects) {
      const frame = tree.byId.get(rect.id);
      expect(frame).toBeDefined();
      if (rect.folded !== undefined || frame?.parent === undefined) continue;
      const parent = by.get(frame.parent);
      if (parent !== undefined) {
        expect(rect.a0).toBeGreaterThanOrEqual(parent.a0 - 1e-9);
        expect(rect.a1).toBeLessThanOrEqual(parent.a1 + 1e-9);
      }
    }
    expect(rects.some(rect => rect.folded !== undefined)).toBe(false);
  });

  it('folds thin neighbours into one frame with a count and the time of all of them, never dropping one', () => {
    const spans: TimeSpan[] = [];
    for (let n = 0; n < 40; n += 1)
      spans.push(span('command', n * 10, n * 10 + 10, { turn: 1, tool: 'Read', target: `f${String(n)}.ts` }));
    spans.push(span('model', 400, 40_400, { turn: 1 }));
    const thin = buildInOrder(spans, none, whole(40_400));
    const axis = makeAxis(0, 40_400, [], 1_000);
    const rects = layoutFrames(thin, { lo: 0, hi: 40_400 }, axis);
    const folded = rects.find(rect => rect.folded !== undefined);
    expect(folded?.folded?.ids).toHaveLength(40);
    expect(folded?.folded?.ms).toBe(400);
    // the folded piece takes the colour of its longest kind, never a grey
    expect(folded?.folded?.kind).toBe('command');
    expect(folded?.a1 ?? 0).toBeGreaterThan(folded?.a0 ?? 0);
    expect((folded?.a1 ?? 0) - (folded?.a0 ?? 0)).toBeGreaterThanOrEqual(1);
    expect(foldedReadout(thin, 400, 40, 'the whole time')).toBe(
      '40 short bars together · under 1 s, 1% of the whole time · zoom in to see each one',
    );
    // zoomed to them they are drawn on their own
    const near = layoutFrames(thin, { lo: 0, hi: 400 }, makeAxis(0, 400, [], 1_000));
    expect(near.filter(rect => rect.folded !== undefined)).toEqual([]);
    expect(near.filter(rect => thin.byId.get(rect.id)?.name.startsWith('Read f')).length).toBe(40);
    expect(MIN_FRAME_PX).toBe(3);
  });

  it('keeps out of the layout whatever is outside the view', () => {
    const second = tree.frames.find(frame => frame.role === 'turn' && frame.name === 'Turn 2');
    const view = viewOf(second as NonNullable<typeof second>);
    const rects = layoutFrames(tree, view, makeAxis(view.lo, view.hi, [], 800));
    expect(rects.some(rect => rect.id === tree.roots[0])).toBe(false);
    expect(rects.some(rect => rect.id === second?.id)).toBe(true);
    expect(rects.find(rect => rect.id === second?.id)?.a0).toBe(0);
  });

  it('says where a zoom is: no crumbs for the whole, the frames above the view otherwise', () => {
    expect(chainOf(tree, everything)).toEqual([]);
    const build = tree.frames.find(frame => frame.name === 'Tests (bun)');
    const chain = chainOf(tree, viewOf(build as NonNullable<typeof build>));
    expect(chain.map(frame => frame.role)).toEqual(['turn', 'kind', 'name']);
    expect(chain.at(-1)?.name).toBe('Tests (bun)');
    expect(chainOf(tree, { lo: tree.from + 5, hi: tree.to - 5 }).length).toBe(0);
    expect(pathOf(tree, build as NonNullable<typeof build>)).toBe('Turn 3 › Builds and tests here › Tests (bun)');
  });

  it('searches by name or kind word, and counts a match inside a match once', () => {
    const none1 = searchFrames(tree, '  ');
    expect(none1.ids.size).toBe(0);
    expect(none1.ms).toBe(0);
    const tests = searchFrames(tree, 'tests');
    expect(tests.ids.size).toBeGreaterThan(0);
    const kind = searchFrames(tree, 'builds and tests');
    // the kind frames match by their kind word and so do the calls under them; their time is counted once
    const buildMs = tree.frames
      .filter(frame => frame.kind === 'build' && frame.role === 'kind')
      .reduce((sum, frame) => sum + frame.ms, 0);
    expect(kind.ms).toBe(buildMs);
    expect(searchFrames(tree, 'nope').ids.size).toBe(0);
  });

  it('names the levels once, per tree', () => {
    expect(buildInOrder([], none, { from: 0, to: 10 }).levels).toEqual(['Turn', 'Kind of work', 'Command']);
    expect(buildAddedUp([], none).levels).toEqual(['Kind of work', 'Command', 'Program']);
    expect(buildPackAddedUp([], none).levels).toEqual(['Ferret', 'Kind of work', 'Command', 'Program']);
  });

  it('gives a turn of only short stretches the colour of the longest kind under it when it is folded', () => {
    const spans: TimeSpan[] = [];
    for (let n = 0; n < 30; n += 1) {
      spans.push(span('model', n * 100, n * 100 + 60, { turn: n + 1 }));
      spans.push(span('build', n * 100 + 60, n * 100 + 100, { turn: n + 1, command: 'test' }));
    }
    const tree = buildInOrder(spans, none, whole(3_000));
    const rects = layoutFrames(tree, { lo: 0, hi: 3_000 }, makeAxis(0, 3_000, [], 60));
    const turns = rects.filter(rect => rect.folded !== undefined && rect.depth === 0);
    expect(turns.length).toBeGreaterThan(0);
    expect(turns.every(rect => rect.folded?.kind === 'model')).toBe(true);
  });

  it('reads a frame aloud: own time, total, share and what failed', () => {
    const failed = tree.frames.find(frame => frame.failed > 0 && frame.role === 'name');
    const text = frameReadout(tree, failed as NonNullable<typeof failed>, 'the time shown');
    expect(text).toContain('Tests (bun)');
    expect(text).toContain('Builds and tests here');
    expect(text).toContain('total 3.1 min');
    expect(text).toContain('1 failed');
    expect(text).toContain('% of the time shown');
    const turn = tree.frames.find(frame => frame.role === 'turn');
    expect(frameReadout(tree, turn as NonNullable<typeof turn>, 'the time shown')).toContain('Turn 1 · total');
    const ci = tree.frames.find(frame => frame.kind === 'ci' && frame.role === 'kind');
    expect(frameReadout(tree, ci as NonNullable<typeof ci>, 'x')).toContain('waiting');
    const stretches = tree.frames.find(frame => frame.count > 1 && frame.role === 'kind');
    if (stretches !== undefined) expect(frameReadout(tree, stretches, 'x')).toContain('stretches');
    const folded = buildInOrder([span('command', 0, 60, { turn: 1, folded: 5 })], none, whole(60));
    const leaf = folded.frames.find(frame => frame.folded !== undefined);
    expect(frameReadout(folded, leaf as NonNullable<typeof leaf>, 'x')).toContain('5 short stretches together');
  });

  it('lists the frames with the most time of their own, and gives a turn or a ferret a neutral tone', () => {
    const top = topFrames(tree, 3);
    expect(top).toHaveLength(3);
    expect(top[0]?.self).toBeGreaterThanOrEqual(top[1]?.self ?? 0);
    const turn = tree.frames.find(frame => frame.role === 'turn');
    expect(toneOf(turn as NonNullable<typeof turn>)).toBe('var(--fg-soft)');
    const ci = tree.frames.find(frame => frame.kind === 'ci');
    expect(toneOf(ci as NonNullable<typeof ci>)).toBe('var(--viz-4)');
  });

  it('never calls something that is not nothing zero percent, nor more than all of it', () => {
    expect(percentOf(0, 100)).toBe(0);
    expect(percentOf(5, 0)).toBe(0);
    expect(percentOf(1, 1_000)).toBe(1);
    expect(percentOf(500, 1_000)).toBe(50);
    expect(percentOf(2_000, 1_000)).toBe(100);
  });
});

describe('the commands left in the background', () => {
  const beside = [
    {
      kind: 'build' as const,
      waiting: true,
      from: 100,
      to: 400,
      tool: 'Bash',
      target: 'bun',
      command: 'build' as const,
      endKnown: true,
    },
    {
      kind: 'build' as const,
      waiting: true,
      from: 200,
      to: 300,
      tool: 'Bash',
      target: 'bun',
      command: 'test' as const,
      endKnown: false,
      failed: true as const,
    },
    {
      kind: 'sleep' as const,
      waiting: true,
      from: 500,
      to: 900,
      tool: 'Bash',
      command: 'sleep' as const,
      endKnown: true,
    },
    { kind: 'command' as const, waiting: false, from: 5_000, to: 6_000, tool: 'Bash', target: 'ls', endKnown: true },
  ];

  it('packs overlapping ones into rows, keeps those that touch the window, and lets the filters cut them too', () => {
    const bars = buildBeside(beside, none, { from: 0, to: 1_000 });
    expect(bars.map(bar => [bar.name, bar.row])).toEqual([
      ['Build (bun)', 0],
      ['Tests (bun)', 1],
      ['Sleep', 0],
    ]);
    expect(bars[1]).toMatchObject({ failed: true, endKnown: false });
    expect(bars[0]?.id).toBe('b:build:100-400');
    expect(buildBeside(beside, withCommand(none, 'test', false), { from: 0, to: 1_000 })).toHaveLength(2);
    expect(buildBeside(beside, withKind(none, 'sleep', false), { from: 0, to: 1_000 })).toHaveLength(2);
    expect(buildBeside(beside, none, { from: 4_000, to: 7_000 }).map(bar => bar.name)).toEqual(['ls']);
  });
});

describe('keeping a zoomed name when the daemon pours it into "other"', () => {
  const row = (extra: Record<string, unknown>, ms = 100, count = 2) =>
    ({ kind: 'command' as const, waiting: false, ms, count, ...extra }) as never;
  const bun = row({ tool: 'Bash', command: 'test', target: 'bun' });
  const gh = row({ tool: 'Bash', command: 'ci', target: 'gh' }, 50, 1);
  const read = row({ tool: 'Read', target: 'a.ts' }, 30, 3);
  const otherOf = (ms: number, count: number) => row({ other: true }, ms, count);
  const sum = (rows: readonly { ms: number }[]): number => rows.reduce((total, each) => total + each.ms, 0);

  it('says where a cell sits in the same ids the tree uses, with and without a lane', () => {
    const rows = [bun, gh, read, row({ other: true }), { kind: 'model', waiting: false, ms: 5, count: 1 } as never];
    const tree = buildAddedUp(rows, none);
    const made = new Set(rows.flatMap(each => frameIdsOfRow(each)));
    for (const frame of tree.frames) expect(made.has(frame.id)).toBe(true);
    expect(frameIdsOfRow(bun)).toEqual(['k:command', 'k:command/w:c:test', 'k:command/w:c:test/n:bun']);
    expect(frameIdsOfRow(read)).toEqual(['k:command', 'k:command/w:t:Read']);
    expect(frameIdsOfRow({ kind: 'model', waiting: false, ms: 5, count: 1 } as never, 'f:a/')).toEqual(['f:a/k:model']);
  });

  it('gives a zoomed name back what it had, out of "other", and the sum stays the same', () => {
    const before = [bun, gh, read];
    const after = [gh, read, otherOf(120, 3)];
    const kept = keepNames(after, before, 'k:command/w:c:test/n:bun');
    expect(sum(kept)).toBe(sum(after));
    expect(kept.find(each => each.target === 'bun')).toMatchObject({ ms: 100, count: 2 });
    expect(kept.find(each => each.other === true)).toMatchObject({ ms: 20, count: 1 });
    // a parent frame holds it too: zoomed to the command word, the name stays
    expect(keepNames(after, before, 'k:command/w:c:test').some(each => each.target === 'bun')).toBe(true);
  });

  it('takes no more than "other" holds now, drops an empty "other", and does nothing when there is nothing to keep', () => {
    const after = [gh, otherOf(40, 1)];
    const kept = keepNames(after, [bun, gh], 'k:command/w:c:test');
    expect(kept.find(each => each.target === 'bun')).toMatchObject({ ms: 40, count: 1 });
    expect(kept.some(each => each.other === true)).toBe(false);
    expect(sum(kept)).toBe(40 + 50);
    // nothing zoomed, nothing before, the name still there, another name, another kind of "other": the read is returned as it is
    expect(keepNames(after, [bun], undefined)).toBe(after);
    expect(keepNames(after, undefined, 'k:command')).toBe(after);
    expect(keepNames([bun, otherOf(10, 1)], [bun], 'k:command')).toEqual([bun, otherOf(10, 1)]);
    expect(keepNames(after, [read], 'k:command/w:c:test')).toEqual(after);
    expect(keepNames([gh], [bun], 'k:command/w:c:test')).toEqual([gh]);
    expect(keepNames([gh, row({ other: true, kind: 'build' }, 9, 1)], [bun], 'k:command/w:c:test')).toHaveLength(2);
    expect(keepNames([gh, otherOf(0, 0)], [bun], 'k:command')).toEqual([gh]);
  });

  it('keeps a name in its own lane of a pack and leaves the others alone', () => {
    const lanes = (breakdown: unknown, other: unknown): never =>
      [{ ferret: 'a', breakdown }, { ferret: 'b', breakdown: other }, { ferret: 'c' }] as never;
    const before = lanes([bun], [bun]);
    const after = lanes([otherOf(100, 2)], [otherOf(100, 2)]);
    const kept = keepLaneNames(after, before, 'f:a/k:command/w:c:test') as unknown as {
      ferret?: string;
      breakdown?: { target?: string }[];
    }[];
    expect(kept[0]?.breakdown?.some(each => each.target === 'bun')).toBe(true);
    expect(kept[1]?.breakdown?.some(each => each.target === 'bun')).toBe(false);
    expect(kept[2]).toEqual({ ferret: 'c' });
    expect(keepLaneNames(after, before, undefined)).toBe(after);
    expect(keepLaneNames(after, undefined, 'f:a/k:command')).toBe(after);
    // a lane the zoom is not in is the same object; a lane with no earlier read has nothing to keep
    expect(keepLaneNames(after, before, 'f:a/k:command')[1]).toBe((after as never as unknown[])[1] as never);
    expect(keepLaneNames(after, [{ ferret: 'z' }] as never, 'f:a/k:command')[0]).toEqual((after as never)[0]);
  });
});

describe('at least, in a name that has its own time and in a group', () => {
  const rows = [
    {
      kind: 'build' as const,
      waiting: false,
      tool: 'Bash',
      command: 'test' as const,
      target: 'bun',
      ms: 600_000,
      count: 3,
    },
    { kind: 'build' as const, waiting: false, tool: 'Bash', command: 'test' as const, ms: 100_000, count: 1 },
    { kind: 'build' as const, waiting: false, other: true as const, ms: 900_000, count: 40 },
  ];
  it('says own at least in the readout of a name that is a floor and has time of its own', () => {
    const tree = buildAddedUp(rows, none);
    const tests = tree.frames.find(frame => frame.name === 'Tests');
    expect(tests?.atLeast).toBe(true);
    expect(tests?.self).toBeGreaterThan(0);
    expect(frameReadout(tree, tests as never, 'the whole time')).toMatch(/own at least /);
  });
  it('a group is a floor only while the "Other names" cell is not in it', () => {
    const tree = buildAddedUp(rows, none);
    const named = tree.frames.filter(frame => frame.role === 'what' && frame.atLeast === true).map(frame => frame.id);
    const other = tree.frames.filter(frame => frame.role === 'other').map(frame => frame.id);
    expect(named.length).toBeGreaterThan(0);
    expect(other.length).toBeGreaterThan(0);
    expect(groupIsFloor(tree, named)).toBe(true);
    expect(groupIsFloor(tree, [...named, ...other])).toBe(false);
  });
});
