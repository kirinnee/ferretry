import { describe, expect, it } from 'bun:test';
import {
  awayLine,
  awayText,
  buildTree,
  filterSummary,
  filterTree,
  firstOpen,
  groupId,
  hasMatch,
  isFiltered,
  kindIsOn,
  kindName,
  keyLabels,
  legendLine,
  NO_FILTER,
  nothingText,
  notTold,
  numbersLine,
  programMatch,
  packEmptyKind,
  packNothingText,
  packTreeMissing,
  packTreeSummary,
  programTable,
  toggleKind,
  type TreeFilter,
  type TreeRow,
  treeFootnote,
  treeSentence,
  treeSummary,
  treeTable,
  wordLabel,
} from '../../../app/features/time/calls-tree-model.ts';
import type { CommandGroup, CommandTree, TreeGroup, TreeNode } from '../../../contract/index.ts';
import { TREE } from './support/time-calls.ts';

const nbsp = (text: string | null | undefined) => (text ?? '').replaceAll('\u00a0', ' ');
const typecheck = TREE.groups[0] as TreeGroup;
const node = (words: TreeNode['words'], over: Partial<TreeNode> = {}): TreeNode => ({
  words,
  cpuMs: 1_000,
  seenMs: 2_000,
  selfMs: 500,
  peakBytes: null,
  runs: 1,
  ...over,
});
const aloneOf = (nodes: readonly TreeNode[]): TreeGroup['alone'] => {
  const per = new Map<TreeNode['words'][number], number>();
  for (const each of nodes)
    per.set(
      each.words.at(-1) as TreeNode['words'][number],
      (per.get(each.words.at(-1) as TreeNode['words'][number]) ?? 0) + each.selfMs,
    );
  return [...per].filter(([, ms]) => ms > 0).map(([word, ms]) => ({ word, ms }));
};
const group = (nodes: TreeNode[], over: Partial<TreeGroup> = {}): TreeGroup => ({
  group: 'build',
  alone: aloneOf(nodes),
  runs: 1,
  wallMs: 10_000,
  cpuMs: nodes.reduce((sum, each) => sum + each.cpuMs, 0),
  away: 0,
  nodes,
  ...over,
});
const treeOf = (...groups: TreeGroup[]): CommandTree => ({ groups, unmeasured: 0, leftOut: 0, noEnd: 0 });
const filter = (over: Partial<TreeFilter>): TreeFilter => ({ ...NO_FILTER, ...over });
const ids = (rows: readonly TreeRow[]): string[] => rows.map(row => row.id);
const open = (...each: string[]): ReadonlySet<string> => new Set(each);
const row = (rows: readonly TreeRow[], id: string): TreeRow => {
  const found = rows.find(each => each.id === id);
  if (found === undefined) throw new Error(`no row ${id} in ${ids(rows).join(', ')}`);
  return found;
};
const ALL_KINDS: readonly CommandGroup[] = ['typecheck', 'test', 'build'];

describe('what the kinds and words are called', () => {
  it('names every meter word a person reads, and the rest as themselves', () => {
    expect(wordLabel('nix')).toBe('nix');
    expect(kindName('ci')).toBe('Waits for CI');
    expect(wordLabel('other')).toBe('Other programs');
    expect(wordLabel('short')).toBe('Programs too quick to see, and the last seconds of ended ones');
    expect(kindName('typecheck')).toBe('Type checks');
    expect(kindName('ferret')).toBe('Waits for other ferrets');
  });
});

describe('the filter', () => {
  it('starts with every kind on; a tap switches one off, the last one on stays, and all on again is no filter', () => {
    expect(kindIsOn(NO_FILTER, 'test')).toBe(true);
    const noTests = toggleKind(NO_FILTER, 'test', ALL_KINDS);
    expect([...noTests.kinds]).toEqual(['typecheck', 'build']);
    expect(kindIsOn(noTests, 'test')).toBe(false);
    expect(kindIsOn(noTests, 'build')).toBe(true);
    const onlyBuild = toggleKind(noTests, 'typecheck', ALL_KINDS);
    expect([...onlyBuild.kinds]).toEqual(['build']);
    expect([...toggleKind(onlyBuild, 'build', ALL_KINDS).kinds]).toEqual(['build']); // the last one on cannot be switched off
    expect(toggleKind(onlyBuild, 'test', ALL_KINDS).kinds.size).toBe(2);
    expect(toggleKind(toggleKind(onlyBuild, 'test', ALL_KINDS), 'typecheck', ALL_KINDS).kinds.size).toBe(0); // all on: no filter
    expect(toggleKind(filter({ program: 'nix' }), 'test', ALL_KINDS).program).toBe('nix');
  });

  it('knows when something is filtered, and says what is on', () => {
    expect(isFiltered(NO_FILTER)).toBe(false);
    expect(isFiltered(filter({ program: '  ' }))).toBe(false);
    expect(isFiltered(filter({ program: 'nix' }))).toBe(true);
    expect(isFiltered(filter({ kinds: new Set(['test' as const]) }))).toBe(true);
    expect(filterSummary(NO_FILTER)).toBe('Filter');
    expect(filterSummary(filter({ kinds: new Set(['test' as const, 'typecheck' as const]) }))).toBe(
      'Filter: tests, type checks',
    );
    expect(filterSummary(filter({ program: ' nix ' }))).toBe('Filter: nix');
    expect(filterSummary(filter({ kinds: new Set(['test' as const]), program: 'bun' }))).toBe('Filter: tests · bun');
  });

  it('keeps the kinds that are on and nothing else: a program typed leaves every total alone', () => {
    expect(filterTree(TREE, NO_FILTER)).toEqual(TREE);
    expect(filterTree(TREE, filter({ kinds: new Set(['test' as const]) })).groups.map(each => each.group)).toEqual([
      'test',
    ]);
    expect(filterTree(TREE, filter({ program: 'nix' }))).toEqual(TREE);
  });

  it('matches the word or what a person reads for it, and knows when nothing matches', () => {
    expect(programMatch(NO_FILTER)).toBeUndefined();
    const nix = programMatch(filter({ program: ' NIX ' }));
    expect(nix?.('nix')).toBe(true);
    expect(nix?.('bun')).toBe(false);
    expect(programMatch(filter({ program: 'quick' }))?.('short')).toBe(true);
    expect(hasMatch(TREE, NO_FILTER)).toBe(true);
    expect(hasMatch(TREE, filter({ program: 'nix' }))).toBe(true);
    expect(hasMatch(TREE, filter({ program: 'zzz' }))).toBe(false);
    // a program with time alone and no stack of its own is a match by program only: its row is there, and there is none by kind
    const noStack = {
      ...TREE,
      groups: TREE.groups.map(each => ({ ...each, alone: [...each.alone, { word: 'jq' as const, ms: 9_000 }] })),
    };
    expect(hasMatch(noStack, filter({ program: 'jq' }))).toBe(false);
    expect(hasMatch(noStack, filter({ program: 'jq' }), 'kind')).toBe(false);
    expect(hasMatch(noStack, filter({ program: 'jq' }), 'program')).toBe(true);
    expect(hasMatch(noStack, filter({ program: 'zzz' }), 'program')).toBe(false);
    expect(hasMatch(noStack, NO_FILTER, 'program')).toBe(true);
    expect(hasMatch(filterTree(TREE, filter({ kinds: new Set(['test' as const]) })), filter({ program: 'nix' }))).toBe(
      false,
    );
  });
});

describe('the words over the table', () => {
  it('says what can happen outside the ferret in one quiet line, never on a row', () => {
    expect(awayText(12, 17)).toBe(
      'nix, docker, ssh and aws can have work done outside the ferret (12 of 17 runs used one of them). That part is not measured.',
    );
    expect(awayLine(TREE)).toBe(awayText(12, 17));
    expect(awayLine(treeOf(group([node(['bash'])])))).toBeUndefined();
  });

  it('says the answer in one sentence: the kind, then up to three programs by the time they had nothing running under them', () => {
    // some runs have no numbers: it says the runs are the measured ones
    expect(nbsp(treeSentence(TREE))).toBe(
      '12 measured type checks took 48 min: bun itself about 31 min, nix 8 min, direnv 4 min.',
    );
    expect(nbsp(treeSentence({ ...TREE, unmeasured: 0 }))).toBe(
      '12 type checks took 48 min: bun itself about 31 min, nix 8 min, direnv 4 min.',
    );
    // a program typed: only the programs that match, of the time of the kind
    expect(nbsp(treeSentence(TREE, filter({ program: 'nix' })))).toBe(
      'nix itself: about 8 min of the 48 min type checks took.',
    );
    expect(treeSentence(TREE, filter({ program: 'zzz' }))).toBeUndefined();
    expect(nbsp(treeSentence(TREE, filter({ program: 'quick' })))).toBe('12 measured type checks took 48 min.'); // the meter's own words are never named
    expect(treeSentence(treeOf())).toBeUndefined();
    const waiting = treeOf(
      group(
        [
          node(['direnv'], { selfMs: 360_000 }),
          node(['direnv', 'nix'], { selfMs: 360_000 }),
          node(['direnv', 'nix', 'bun'], { selfMs: 20_000 }),
        ],
        { group: 'typecheck', wallMs: 2_880_000 },
      ),
    );
    expect(nbsp(treeSentence(waiting))).toBe(
      'Type checks took 48 min: direnv itself about 6 min, nix 6 min, bun 20 s.',
    );
    const filtered = nbsp(treeSentence(TREE, filter({ kinds: new Set(['test' as const, 'typecheck' as const]) })));
    expect(filtered).toBe(
      '17 measured type checks and tests took 1 h 9 min: bun itself about 49 min, nix 8 min, direnv 4 min.',
    );
    // the same minute once: the exact time of a program is the contract's `alone`, never a sum of stacks side by side
    const sideBySide = treeOf(
      group([node(['bun'], { selfMs: 600_000 }), node(['bash', 'bun'], { selfMs: 600_000 })], {
        group: 'lint',
        wallMs: 600_000,
        alone: [{ word: 'bun', ms: 600_000 }],
      }),
    );
    expect(nbsp(treeSentence(sideBySide))).toBe('Lint and format runs took 10 min: bun itself about 10 min.');
    // nothing was alone, or only the meter's own words: just the time
    expect(nbsp(treeSentence(treeOf(group([node(['other'], { selfMs: 5_000 }), node(['bash'], { selfMs: 0 })]))))).toBe(
      'Builds took 10 s.',
    );
  });

  it('gives the closed fold its one line', () => {
    const on = { meter: { state: 'on' as const }, live: true };
    const off = { meter: { state: 'off' as const, why: 'No readings right now: none here.' }, live: true };
    // closed and open say the same thing: why the meter is off, in its own words; else running, nothing yet; else a stopped ferret
    expect(treeSummary(TREE, off)).toBe('No readings right now: none here.');
    expect(nothingText(off)).toBe('No readings right now: none here.');
    expect(nothingText({ meter: { state: 'off' }, live: false })).toBe(
      'The call meter is not running on this computer.',
    );
    expect(treeSummary(treeOf(), on)).toBe('Measured from now on. Commands show up here as the ferret works.');
    expect(nothingText(on)).toBe(treeSummary(treeOf(), on));
    expect(treeSummary(treeOf(), { ...on, live: false })).toBe('Nothing was measured for this ferret.');
    expect(nbsp(treeSummary(TREE, on))).toStartWith('12 measured type checks took 48 min: bun itself about 31 min');
  });

  it('says what the bars and numbers are, once, for each view and order', () => {
    expect(legendLine('time', 'kind')).toStartWith('Itself: about the time');
    expect(legendLine('cpu', 'kind')).toStartWith('Itself: processor time of the program itself');
    expect(legendLine('time', 'kind')).not.toContain('Striped');
    expect(keyLabels('kind')).toEqual(['Itself', 'What it started']); // the two swatches above the table
    expect(keyLabels('program')).toEqual(['Itself']);
    expect(legendLine('time', 'program')).toContain('over all kinds of work');
    expect(legendLine('time', 'kind')).toContain('Programs that run side by side each count their own time');
    expect(legendLine('cpu', 'program')).toContain('over all kinds of work');
  });

  it('counts what the tree could not cover', () => {
    expect(treeFootnote(TREE)).toBe('2 shell runs have no tree (too short, shared or not measured).');
    expect(treeFootnote({ groups: [], unmeasured: 0, leftOut: 3, noEnd: 0 })).toBe(
      '3 shorter shell runs are not in it.',
    );
    expect(treeFootnote({ groups: [], unmeasured: 1, leftOut: 2, noEnd: 4 })).toBe(
      '1 shell runs have no tree (too short, shared or not measured); 4 shell runs have no known end; 2 shorter shell runs are not in it.',
    );
    expect(treeFootnote({ groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 })).toBeUndefined();
  });
});

describe('the stacks as a tree', () => {
  it('builds a parent no stack names with nothing of its own but the time and runs of what is under it, and keeps processor and memory of the program itself', () => {
    const built = buildTree([
      node(['nix', 'bun'], { cpuMs: 5_000, seenMs: 9_000, selfMs: 9_000, peakBytes: 7, runs: 3 }),
      node(['nix', 'git'], { cpuMs: 1_000, seenMs: 4_000, peakBytes: 9, runs: 1 }),
    ]);
    expect(built).toHaveLength(1);
    const top = built[0];
    expect(top?.words).toEqual(['nix']);
    expect(top?.cpuMs).toBe(0);
    expect(top?.underCpuMs).toBe(6_000);
    expect(top?.seenMs).toBe(9_000);
    expect(top?.selfMs).toBe(0);
    expect(top?.measured).toBe(false);
    expect(built[0]?.kids[0]?.measured).toBe(true);
    expect(top?.peak).toBeNull();
    expect(top?.runs).toBe(3);
    expect(top?.kids.map(kid => kid.words.join('>'))).toEqual(['nix>bun', 'nix>git']);
    expect(top?.kids[0]?.peak).toBe(7);
  });

  it('counts what no stack holds as not told apart, never below zero', () => {
    expect(notTold(typecheck)).toBe(23_000);
    expect(notTold(group([node(['bash'], { cpuMs: 9_000 })], { cpuMs: 4_000 }))).toBe(0);
  });
});

describe('the table of kinds', () => {
  it('opens the biggest kind one level and nothing else; a kind has totals and no "itself"', () => {
    const first = firstOpen(TREE);
    expect([...first]).toEqual([groupId('typecheck')]);
    expect(firstOpen(treeOf()).size).toBe(0);
    const rows = treeTable(TREE, 'time', first);
    expect(ids(rows)).toEqual(['kind:typecheck', 'typecheck|direnv', 'typecheck|#told', 'kind:test']);
    const [head, program, told, other] = rows as [TreeRow, TreeRow, TreeRow, TreeRow];
    expect(head).toMatchObject({
      kind: 'group',
      depth: 0,
      label: 'Type checks',
      openable: true,
      open: true,
      runs: '12',
      own: null,
    });
    expect(nbsp(head.time)).toBe('48 min');
    expect(nbsp(head.cpu)).toBe('24 min'); // the kind's total processor time
    expect(head.memory).toBe('1.8 GB');
    expect(program).toMatchObject({ kind: 'node', depth: 1, label: 'direnv', openable: true, open: false });
    expect(told).toMatchObject({
      kind: 'not-told',
      label: 'Not told apart',
      openable: false,
      sharePct: '–',
      time: '–',
    });
    expect(nbsp(told.cpu)).toBe('23 s');
    expect(other.open).toBe(false);
  });

  it('gives each program the processor time and memory of the program ITSELF, never those of what it started', () => {
    const rows = treeTable(
      TREE,
      'time',
      open(
        'kind:typecheck',
        'typecheck|direnv',
        'typecheck|direnv>bash',
        'typecheck|direnv>bash>nix',
        'typecheck|direnv>bash>nix>bun',
      ),
    );
    const nix = row(rows, 'typecheck|direnv>bash>nix');
    expect(nbsp(nix.cpu)).toBe('38 s');
    expect(nix.memory).toBe('380 MB');
    expect(nbsp(nix.own)).toBe('8 min');
    expect(nbsp(nix.time)).toBe('45 min'); // the time includes what it started
    const bun = row(rows, 'typecheck|direnv>bash>nix>bun');
    expect(nbsp(bun.cpu)).toBe('22 min');
    expect(bun.memory).toBe('1.8 GB');
    expect(nbsp(row(rows, 'typecheck|direnv').cpu)).toBe('2 s');
  });

  it('shows what a program started when its row is open, longest first, and a leaf row has nothing to open', () => {
    const rows = treeTable(
      TREE,
      'time',
      open(
        'kind:typecheck',
        'typecheck|direnv',
        'typecheck|direnv>bash',
        'typecheck|direnv>bash>nix',
        'typecheck|direnv>bash>nix>bun',
      ),
    );
    expect(ids(rows).filter(id => id.startsWith('typecheck|') && !id.endsWith('#told'))).toEqual([
      'typecheck|direnv',
      'typecheck|direnv>bash',
      'typecheck|direnv>bash>nix',
      'typecheck|direnv>bash>nix>bun',
      'typecheck|direnv>bash>nix>bun>short',
      'typecheck|direnv>bash>nix>git',
    ]);
    expect(row(rows, 'typecheck|direnv>bash>nix>bun')).toMatchObject({ depth: 4, openable: true, label: 'bun' });
    expect(row(rows, 'typecheck|direnv>bash>nix>bun>short').label).toBe(
      'Programs too quick to see, and the last seconds of ended ones',
    );
    expect(row(rows, 'typecheck|direnv>bash>nix>bun>short').time).toBe('–'); // the meter's own words never show a time
    expect(row(rows, 'typecheck|direnv>bash>nix>bun>short').own).toBe('–'); // nor an itself
    expect(row(rows, 'typecheck|direnv>bash>nix>bun>short')).toMatchObject({ sharePct: '–', ownFrac: 0, waitFrac: 0 }); // by time no share and no bar, never "0%"
    // a parent no stack names has no numbers of its own: a dash, never "under 1 s"
    const parent = treeTable(
      treeOf(group([node(['nix', 'bun'], { cpuMs: 5_000, seenMs: 9_000, selfMs: 9_000 })])),
      'time',
      open('kind:build'),
    );
    expect(row(parent, 'build|nix')).toMatchObject({ own: '–', cpu: '–' });
    const odd = treeTable(
      treeOf(group([node(['bash'], { seenMs: 2_000, selfMs: 9_000 })])),
      'time',
      open('kind:build'),
    );
    expect(row(odd, 'build|bash').time).toBe('–'); // itself above the time it was alive: no Time
    expect(nbsp(row(odd, 'build|bash').own)).toBe('9 s');
    // a leaf is never open, even when its id is in the set
    const leaf = treeTable(TREE, 'time', open('kind:typecheck', 'typecheck|direnv>bash>nix>git'));
    expect(ids(leaf)).toEqual(ids(treeTable(TREE, 'time', open('kind:typecheck'))));
    const all = treeTable(TREE, 'time', new Set(), true);
    expect(row(all, 'typecheck|direnv>bash>nix>git')).toMatchObject({ openable: false, open: false });
  });

  it('uses ONE base for every bar and percent, so a child is never above its parent and the length and the number go together', () => {
    const rows = treeTable(TREE, 'time', new Set(), true);
    const base = 48 + 21; // minutes of all the command time on the page
    const head = row(rows, 'kind:typecheck');
    expect(head.ownFrac).toBeCloseTo(48 / base, 5);
    expect(head.waitFrac).toBe(0); // a kind is not a program: one plain bar
    expect(head.sharePct).toBe('70%');
    const nix = row(rows, 'typecheck|direnv>bash>nix');
    expect(nix.ownFrac).toBeCloseTo(8 / base, 5);
    expect(nix.waitFrac).toBeCloseTo(37 / base, 5); // nix was alive 45 min: 8 on its own, 37 in what it started
    expect(nix.sharePct).toBe('65%'); // 45 of 69
    for (const each of rows) {
      expect(each.ownFrac + each.waitFrac).toBeLessThanOrEqual(1.0000001);
      expect(each.ownFrac).toBeGreaterThanOrEqual(0);
    }
    // under its kind, every row is within the kind's bar
    let kind = head;
    for (const each of rows) {
      if (each.kind === 'group') kind = each;
      else expect(each.ownFrac + each.waitFrac).toBeLessThanOrEqual(kind.ownFrac + 1e-9);
    }
  });

  it('sorts by processor time: the solid bar is the program itself, the striped bar what it started', () => {
    const rows = treeTable(TREE, 'cpu', open('kind:typecheck', 'kind:test', 'typecheck|direnv'));
    expect(ids(rows).filter(id => id.startsWith('kind:'))).toEqual(['kind:test', 'kind:typecheck']);
    const direnv = row(rows, 'typecheck|direnv');
    expect(direnv.ownFrac).toBeCloseTo(2 / (2_400 + 1_460), 5); // 2 s of its own, over all processor time
    expect(direnv.waitFrac).toBeCloseTo(1_435 / (2_400 + 1_460), 5); // 1,435 s in what it started
    expect(row(rows, 'typecheck|#told').sharePct).not.toBe('–');
    expect(row(rows, 'kind:test').waitFrac).toBe(0);
  });

  it('draws nothing for a kind with no time and no processor time', () => {
    const empty = treeTable(
      treeOf(group([node(['bash'], { seenMs: 0, selfMs: 0, cpuMs: 0 })], { wallMs: 0, cpuMs: 0 })),
      'time',
      open('kind:build'),
    );
    expect(empty.map(each => [each.ownFrac, each.waitFrac, each.sharePct])).toEqual([
      [0, 0, '0%'],
      [0, 0, '0%'],
    ]);
  });

  it('folds the rows under 1% into one row that opens, but never the meter’s own words, and never a single one', () => {
    const many = treeTable(
      treeOf(
        group(
          [
            node(['bash'], { seenMs: 9_000_000, cpuMs: 100_000 }),
            node(['bash', 'git'], { seenMs: 50_000, cpuMs: 50 }),
            node(['bash', 'rg'], { seenMs: 40_000, cpuMs: 30, selfMs: 40_000, peakBytes: 5, runs: 4 }),
            node(['bash', 'fd'], { seenMs: 30_000, cpuMs: 20, peakBytes: 9 }),
            node(['bash', 'short'], { seenMs: 20_000, cpuMs: 10 }),
          ],
          { wallMs: 10_000_000, cpuMs: 100_110 },
        ),
      ),
      'time',
      open('kind:build', 'build|bash'),
    );
    expect(ids(many)).toEqual(['kind:build', 'build|bash', 'build|bash>short', 'build|bash#more']);
    expect(row(many, 'build|bash#more')).toMatchObject({
      kind: 'more',
      time: '–', // rows that ran beside each other have no time of their own, so no percent and no bar either
      sharePct: '–',
      ownFrac: 0,
      waitFrac: 0,
      label: '3 more, under 1%',
      openable: true,
      open: false,
      depth: 2,
      runs: '4',
      memory: '9 B',
    });
    const opened = treeTable(
      treeOf(
        group(
          [
            node(['bash'], { seenMs: 9_000_000, cpuMs: 100_000 }),
            node(['bash', 'git'], { seenMs: 50_000, cpuMs: 50 }),
            node(['bash', 'rg'], { seenMs: 40_000, cpuMs: 30 }),
          ],
          { wallMs: 10_000_000, cpuMs: 100_080 },
        ),
      ),
      'time',
      open('kind:build', 'build|bash', 'build|bash#more'),
    );
    expect(ids(opened)).toEqual(['kind:build', 'build|bash', 'build|bash#more', 'build|bash>git', 'build|bash>rg']);
    // by processor time the folded row's bar is solid and striped like any other
    const byCpu = treeTable(
      treeOf(
        group(
          [node(['bash'], { cpuMs: 100_000 }), node(['bash', 'git'], { cpuMs: 5 }), node(['bash', 'rg'], { cpuMs: 4 })],
          { wallMs: 10_000_000, cpuMs: 100_009 },
        ),
      ),
      'cpu',
      open('kind:build', 'build|bash'),
    );
    expect(row(byCpu, 'build|bash#more').cpu).toContain('under 1 s');
    // one small row alone stays where it is
    const single = treeTable(
      treeOf(
        group([node(['bash'], { seenMs: 9_000_000 }), node(['bash', 'git'], { seenMs: 50_000 })], {
          wallMs: 10_000_000,
        }),
      ),
      'time',
      open('kind:build', 'build|bash'),
    );
    expect(ids(single)).toEqual(['kind:build', 'build|bash', 'build|bash>git']);
  });

  it('with a program typed keeps what is above, the hit and what runs UNDER it, whole, on the same base as without it', () => {
    const nix = programMatch(filter({ program: 'nix' }));
    const rows = treeTable(TREE, 'time', new Set(), false, nix);
    expect(ids(rows)).toEqual([
      'kind:typecheck',
      'typecheck|direnv',
      'typecheck|direnv>bash',
      'typecheck|direnv>bash>nix',
    ]);
    // the kind keeps its own totals and the base of the percents: nothing moves because a program is typed
    const plain = treeTable(TREE, 'time', open('kind:typecheck'));
    expect(row(rows, 'kind:typecheck')).toMatchObject({
      cpu: row(plain, 'kind:typecheck').cpu,
      sharePct: row(plain, 'kind:typecheck').sharePct,
      time: row(plain, 'kind:typecheck').time,
      forced: true,
    });
    // above the hit: open, no button; the hit itself opens and closes as always
    expect(row(rows, 'typecheck|direnv')).toMatchObject({ forced: true, open: true });
    expect(row(rows, 'typecheck|direnv>bash>nix')).toMatchObject({ forced: false, open: false, openable: true });
    const opened = treeTable(TREE, 'time', open('typecheck|direnv>bash>nix'), false, nix);
    expect(ids(opened)).toContain('typecheck|direnv>bash>nix>bun'); // what runs under nix can be reached
    expect(ids(opened).some(id => id.startsWith('typecheck|direnv>bash>nix>git'))).toBe(true);
    expect(nbsp(row(opened, 'typecheck|direnv>bash>nix>bun').cpu)).toBe('22 min'); // whole numbers
    expect(row(opened, 'typecheck|direnv>bash>nix').ownFrac).toBeCloseTo(
      row(
        treeTable(TREE, 'time', open('kind:typecheck', 'typecheck|direnv', 'typecheck|direnv>bash'), false),
        'typecheck|direnv>bash>nix',
      ).ownFrac,
      9,
    );
    expect(ids(rows)).not.toContain('typecheck|#told'); // the part nobody was told about is not the program's
    expect(ids(rows)).not.toContain('kind:test'); // tests ran no nix
    // a hit on a stack at the top: no ancestor, and a word that is a hit twice
    const top = treeTable(TREE, 'time', new Set(), false, programMatch(filter({ program: 'direnv' })));
    expect(row(top, 'typecheck|direnv')).toMatchObject({ forced: false });
  });

  it('gives a row above a hit the numbers it has without the filter, and never joins a hit or a row above one into "N more"', () => {
    const plain = treeTable(TREE, 'cpu', open('typecheck|direnv', 'typecheck|direnv>bash', 'kind:typecheck'));
    for (const program of ['git', 'nix', 'bun']) {
      const rows = treeTable(TREE, 'cpu', new Set(), false, programMatch(filter({ program })));
      for (const each of rows) {
        const same = plain.find(other => other.id === each.id);
        if (same !== undefined)
          expect([each.id, each.cpu, each.time, each.runs, each.memory, each.ownFrac, each.waitFrac]).toEqual([
            same.id,
            same.cpu,
            same.time,
            same.runs,
            same.memory,
            same.ownFrac,
            same.waitFrac,
          ]);
      }
    }
    // a hit under 1% sits in its place, not inside "2 more, under 1%"
    const small = treeTable(
      treeOf(
        group(
          [
            node(['bash'], { seenMs: 9_000_000, cpuMs: 100_000 }),
            node(['bash', 'git'], { seenMs: 50_000, cpuMs: 50 }),
            node(['bash', 'rg'], { seenMs: 40_000, cpuMs: 30 }),
          ],
          { wallMs: 10_000_000, cpuMs: 100_080 },
        ),
      ),
      'time',
      new Set(),
      false,
      programMatch(filter({ program: 'git' })),
    );
    expect(ids(small)).toEqual(['kind:build', 'build|bash', 'build|bash>git']);
  });

  it('holds on random trees: the programs under a kind plus "not told apart" add up to the kind’s row, and a child is never above its parent', () => {
    let seed = 7;
    const next = (): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) % 2_147_483_648;
      return Math.abs(seed) / 2_147_483_648;
    };
    const words = ['direnv', 'bash', 'nix', 'bun', 'git', 'rg', 'short'] as const;
    for (let round = 0; round < 60; round++) {
      const groups: TreeGroup[] = (['typecheck', 'test'] as const).map(kind => {
        const stacks = new Map<string, TreeNode>();
        for (let i = 0; i < 1 + Math.floor(next() * 12); i++) {
          const depth = 1 + Math.floor(next() * 4);
          const ws = Array.from(
            { length: depth },
            () => words[Math.floor(next() * words.length)] as (typeof words)[number],
          );
          stacks.set(ws.join('>'), {
            words: ws,
            cpuMs: Math.floor(next() * 20_000),
            seenMs: Math.floor(next() * 1_000_000),
            selfMs: Math.floor(next() * 100_000),
            peakBytes: next() < 0.2 ? null : Math.floor(next() * 1e9),
            runs: 1 + Math.floor(next() * 9),
          });
        }
        const nodes = [...stacks.values()];
        const held = nodes.reduce((total, each) => total + each.cpuMs, 0);
        return group(nodes, { group: kind, wallMs: 1_000_000, cpuMs: held + Math.floor(next() * 5_000), runs: 9 });
      });
      for (const order of ['time', 'cpu'] as const) {
        const rows = treeTable(treeOf(...groups), order, new Set(), true);
        let kindRow: TreeRow | undefined;
        let held = 0;
        const close = (): void => {
          if (kindRow !== undefined) expect(held).toBe(kindRow.cpuMs);
        };
        for (const each of rows) {
          if (each.kind === 'group') {
            close();
            kindRow = each;
            held = 0;
          } else {
            if (each.kind === 'node' || each.kind === 'not-told') held += each.cpuMs;
            if (each.kind === 'node')
              expect(each.ownFrac + each.waitFrac).toBeLessThanOrEqual((kindRow as TreeRow).ownFrac + 1e-9);
          }
        }
        close();
      }
    }
  });
});

describe('"other programs" has a measured time, only "too quick to see" has none', () => {
  // an unlisted program takes most of the time: 7 s of the 10 s, nix 2 s, bash 1 s
  const tree = treeOf(
    group([
      node(['bash'], { selfMs: 1_000, seenMs: 10_000, cpuMs: 100 }),
      node(['bash', 'other'], { selfMs: 7_000, seenMs: 7_000, cpuMs: 500 }),
      node(['bash', 'nix'], { selfMs: 2_000, seenMs: 2_000, cpuMs: 300 }),
    ]),
  );
  const shares = (rows: readonly TreeRow[]): number[] =>
    rows.filter(each => each.kind === 'program').map(each => Number.parseInt(each.sharePct, 10));

  it('by program, by time: it stands on top with its itself, percent and bar, and the percents add up to 100%', () => {
    const rows = programTable(tree, 'time', new Set());
    expect(ids(rows).slice(0, 3)).toEqual(['word:other', 'word:nix', 'word:bash']);
    expect(row(rows, 'word:other')).toMatchObject({ label: 'Other programs', sharePct: '70%', ownFrac: 0.7 });
    expect(nbsp(row(rows, 'word:other').own)).toBe('7 s');
    expect(shares(rows).reduce((total, each) => total + each, 0)).toBe(100);
    const opened = programTable(tree, 'time', open('word:other'));
    expect(row(opened, 'word:other|build')).toMatchObject({ own: row(rows, 'word:other').own, sharePct: '70%' });
  });

  it('by kind of work, by time: its row shows its itself, its percent and its bar like any program', () => {
    const rows = treeTable(tree, 'time', new Set(), true);
    const other = row(rows, 'build|bash>other');
    expect(nbsp(other.own)).toBe('7 s');
    expect(nbsp(other.time)).toBe('7 s');
    expect(other.sharePct).toBe('70%');
    expect(other.ownFrac).toBe(0.7);
  });

  it('never opens the sentence and is never named the biggest program there', () => {
    expect(nbsp(treeSentence(tree))).toBe('Builds took 10 s: nix itself about 2 s, bash 1 s.');
    expect(nbsp(treeSentence(tree, filter({ program: 'other' })))).not.toContain('other itself');
  });

  it('a row that is "too quick to see" still has no itself, no time, no share and no bar by time', () => {
    const quick = treeOf(
      group([node(['bash', 'short'], { selfMs: 0, seenMs: 0, cpuMs: 5 }), node(['bash'], { selfMs: 4_000 })]),
    );
    const rows = programTable(quick, 'time', new Set());
    expect(row(rows, 'word:short')).toMatchObject({ own: '–', sharePct: '–', ownFrac: 0 });
    expect(row(treeTable(quick, 'time', new Set(), true), 'build|bash>short')).toMatchObject({
      time: '–',
      own: '–',
      sharePct: '–',
      ownFrac: 0,
    });
  });
});

describe('the command tree over a pack', () => {
  it('says what it holds in the closed line without reading it, and says what is missing in one line only when something is', () => {
    expect(packTreeSummary(6)).toBe('What ran inside the commands of 6 ferrets');
    expect(packTreeSummary(1)).toBe('What ran inside the commands of 1 ferret');
    const whole = { total: 6, shown: 6, read: 6, partial: 0, unread: 0, unreadable: 0, noReadings: 0 };
    expect(packTreeMissing(whole)).toBeUndefined();
    expect(packTreeMissing({ ...whole, read: 4, partial: 1, unread: 1 })).toBe('Read so far: 4 of 6 ferrets.');
    expect(packTreeMissing({ ...whole, read: 4, noReadings: 2 })).toBe('2 ferrets have no readings.');
    expect(packTreeMissing({ ...whole, noReadings: 1 })).toBe('1 ferret has no readings.');
    expect(packTreeMissing({ ...whole, read: 5, unreadable: 1 })).toBe('1 ferret could not be read.');
    expect(packTreeMissing({ ...whole, total: 55, shown: 40, read: 40 })).toBe('Showing 40 of 55 ferrets.');
  });

  it('says the empty pack in its own words, never about "this ferret"', () => {
    const whole = { total: 6, shown: 6, read: 6, partial: 0, unread: 0, unreadable: 0, noReadings: 0 };
    const on = (live: boolean) => ({ meter: { state: 'on' as const }, live });
    expect(packNothingText(whole, on(true))).toBe('Measured from now on. Commands show up here as the ferrets work.');
    expect(packNothingText(whole, on(false))).toBe('Nothing was measured for these ferrets.');
    expect(packNothingText({ ...whole, read: 0, unread: 6 }, on(false))).toBe(
      'Not read far enough yet to show any command.',
    );
    expect(packNothingText({ ...whole, read: 2, partial: 1 }, on(true))).toBe(
      'Not read far enough yet to show any command.',
    );
    const off = {
      meter: {
        state: 'off' as const,
        why: 'No readings right now: the call meter has no numbers for these ferrets yet.',
      },
      live: false,
    };
    expect(packNothingText({ ...whole, noReadings: 6 }, off)).toBe(
      'Nothing was measured for these ferrets. Commands are measured while they run, so older ones have no numbers.',
    );
    // a meter that did not answer, or none on this machine: its own words, a ferret turned into ferrets
    const silent = { meter: { state: 'off' as const, why: 'The meter did not answer for this ferret.' }, live: false };
    expect(packNothingText(whole, silent)).toBe('The meter did not answer for these ferrets.');
    // the line over an empty tree never repeats what the tree says
    const some = { ...whole, read: 4, unread: 2, noReadings: 4 };
    expect(packTreeMissing(some)).toBe('Read so far: 4 of 6 ferrets. 4 ferrets have no readings.');
    expect(packTreeMissing(some, 'unread')).toBe('4 ferrets have no readings.');
    expect(packTreeMissing({ ...whole, noReadings: 6 }, 'none-measured')).toBeUndefined();
    expect(packEmptyKind({ ...whole, noReadings: 6 }, off)).toBe('none-measured');
    expect(packEmptyKind(whole, { meter: { state: 'off' }, live: false })).toBe('meter');
    // ferrets not read yet come before "no readings": the old ones were read first, the daemon says "off", and a tree can still come
    expect(packEmptyKind({ ...whole, read: 4, unread: 2, noReadings: 4 }, off)).toBe('unread');
    expect(packEmptyKind({ ...whole, read: 4, partial: 2, noReadings: 4 }, off)).toBe('unread');
    expect(packNothingText(whole, { meter: { state: 'off' }, live: false })).toBe(
      'The call meter is not running on this computer.',
    );
  });

  // a pack has far more than 40 stacks: a program whose stack was folded into "other" still has its time alone, which is never cut
  const folded = treeOf(
    group([node(['bash'], { selfMs: 1_000, seenMs: 10_000, cpuMs: 100 })], {
      alone: [
        { word: 'nix', ms: 6_000 },
        { word: 'bash', ms: 1_000 },
        { word: 'git', ms: 3_000 },
      ],
      cpuMs: 100,
    }),
  );

  it('by program, by time: a program with time alone and no stack of its own still has its row, with a dash for what is not known', () => {
    const rows = programTable(folded, 'time', new Set());
    expect(ids(rows).slice(0, 3)).toEqual(['word:nix', 'word:git', 'word:bash']);
    expect(row(rows, 'word:nix')).toMatchObject({ cpu: '–', memory: '–', runs: '–', sharePct: '60%', ownFrac: 0.6 });
    expect(nbsp(row(rows, 'word:nix').own)).toBe('6 s');
    expect(row(rows, 'word:bash').runs).toBe('1'); // one with a stack of its own keeps all its numbers
    expect(
      rows
        .filter(each => each.kind === 'program')
        .reduce((total, each) => total + Number.parseInt(each.sharePct, 10), 0),
    ).toBe(100);
    const opened = programTable(folded, 'time', open('word:nix'));
    expect(row(opened, 'word:nix|build')).toMatchObject({ cpu: '–', runs: '–', sharePct: '60%' });
  });

  it('by program, runs are a dash unless the program has a stack in every kind it has time in', () => {
    const mixed = treeOf(
      group([node(['bash'], { runs: 4 })], { group: 'build' }),
      group([node(['direnv'], { runs: 2 })], {
        group: 'test',
        alone: [
          { word: 'bash', ms: 1_000 },
          { word: 'direnv', ms: 500 },
        ],
      }),
    );
    const rows = programTable(mixed, 'time', open('word:bash'));
    expect(row(rows, 'word:bash').runs).toBe('–'); // build has a stack for it, test has only time alone: 4 would be too few
    expect(row(rows, 'word:bash|build').runs).toBe('4');
    expect(row(rows, 'word:bash|test').runs).toBe('–');
    expect(row(rows, 'word:direnv').runs).toBe('2'); // a stack in the one kind it has time in
  });

  it('by processor: the program with no stack has no share and no bar, never 0%', () => {
    const rows = programTable(folded, 'cpu', open('word:nix'));
    expect(row(rows, 'word:nix')).toMatchObject({ sharePct: '–', ownFrac: 0, cpu: '–' });
    expect(row(rows, 'word:nix|build')).toMatchObject({ sharePct: '–', ownFrac: 0 });
    expect(row(rows, 'word:bash').sharePct).not.toBe('–');
  });

  it('a program typed finds the one that has no stack as well', () => {
    const rows = programTable(folded, 'time', new Set(), false, programMatch(filter({ program: 'nix' })));
    expect(ids(rows)).toEqual(['word:nix']);
  });
});

describe('a filter hides rows and never changes a number', () => {
  it('holds on random trees: for every program word, every visible row has the numbers it has without the filter, in both orders', () => {
    let seed = 21;
    const next = (): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) % 2_147_483_648;
      return Math.abs(seed) / 2_147_483_648;
    };
    const words = ['direnv', 'bash', 'nix', 'bun', 'git', 'rg', 'short'] as const;
    const numbers = (each: TreeRow): unknown[] => [
      each.time,
      each.own,
      each.cpu,
      each.memory,
      each.runs,
      each.ownFrac,
      each.waitFrac,
      each.sharePct,
    ];
    for (let round = 0; round < 40; round++) {
      const groups: TreeGroup[] = (['typecheck', 'test'] as const).map(kind => {
        const stacks = new Map<string, TreeNode>();
        for (let i = 0; i < 1 + Math.floor(next() * 12); i++) {
          const ws = Array.from(
            { length: 1 + Math.floor(next() * 4) },
            () => words[Math.floor(next() * words.length)] as (typeof words)[number],
          );
          stacks.set(ws.join('>'), {
            words: ws,
            cpuMs: Math.floor(next() * 20_000),
            seenMs: Math.floor(next() * 1_000_000),
            selfMs: Math.floor(next() * 100_000),
            peakBytes: next() < 0.2 ? null : Math.floor(next() * 1e9),
            runs: 1 + Math.floor(next() * 9),
          });
        }
        const nodes = [...stacks.values()];
        return group(nodes, {
          group: kind,
          wallMs: 1_000_000,
          cpuMs: nodes.reduce((total, each) => total + each.cpuMs, 0) + 1_000,
          runs: 9,
        });
      });
      const tree = treeOf(...groups);
      for (const order of ['time', 'cpu'] as const) {
        const plain = new Map(treeTable(tree, order, new Set(), true).map(each => [each.id, each] as const));
        const plainPrograms = new Map(programTable(tree, order, new Set(), true).map(each => [each.id, each] as const));
        for (const word of words) {
          const match = programMatch(filter({ program: word }));
          for (const each of treeTable(tree, order, new Set(), true, match)) {
            if (each.kind === 'more') continue; // a joined row has no numbers of its own
            expect(plain.get(each.id) === undefined ? `no row ${each.id}` : numbers(each)).toEqual(
              plain.get(each.id) === undefined ? `no row ${each.id}` : numbers(plain.get(each.id) as TreeRow),
            );
          }
          for (const each of programTable(tree, order, new Set(), true, match))
            expect(numbers(each)).toEqual(numbers(plainPrograms.get(each.id) as TreeRow));
        }
      }
    }
  });
});

describe('the table of programs', () => {
  it('lists one row per program over all kinds, itself: nix is 38 s and 380 MB, bun 17 runs over the kinds, and opens to the kinds', () => {
    const rows = programTable(TREE, 'time', new Set());
    expect(ids(rows)).toEqual([
      'word:bun',
      'word:nix',
      'word:direnv',
      'word:git',
      'word:bash',
      'word:short',
      'word:#told',
    ]);
    const bun = row(rows, 'word:bun');
    expect(bun).toMatchObject({ kind: 'program', label: 'bun', time: '–', runs: '17', openable: true }); // 12 type checks + 5 test runs
    expect(nbsp(bun.own)).toBe('49 min'); // 31 min in type checks and 18 in tests: never the minutes of what it waited for
    expect(bun.memory).toBe('2.4 GB'); // the largest, not a sum
    const nix = row(rows, 'word:nix');
    expect(nbsp(nix.cpu)).toBe('38 s');
    expect(nix.memory).toBe('380 MB');
    expect(nix.runs).toBe('12');
    expect(row(rows, 'word:short')).toMatchObject({ own: '–', sharePct: '–', ownFrac: 0 }); // no itself by time: no percent, no bar, never "0%"
    expect(row(programTable(TREE, 'cpu', new Set()), 'word:short').sharePct).not.toBe('–'); // by processor it has a share
    const told = rows.at(-1) as TreeRow;
    expect(told).toMatchObject({ kind: 'not-told', label: 'Not told apart', own: '–' });
    expect(nbsp(told.cpu)).toBe('1.7 min'); // 23 s in type checks and 79 s in tests
    const opened = programTable(TREE, 'time', open('word:bun'));
    expect(ids(opened).slice(0, 3)).toEqual(['word:bun', 'word:bun|typecheck', 'word:bun|test']);
    const inKind = opened[1] as TreeRow;
    expect(inKind).toMatchObject({ kind: 'in-kind', label: 'Type checks', depth: 1, openable: false, runs: '12' });
    expect(nbsp(inKind.own)).toBe('31 min');
    expect(nbsp((opened[2] as TreeRow).own)).toBe('18 min');
    expect((opened[2] as TreeRow).runs).toBe('5');
  });

  it('sorts by processor time, opens every row while a program is typed, and is empty for an empty tree', () => {
    const rows = programTable(TREE, 'cpu', new Set());
    expect((rows[0] as TreeRow).id).toBe('word:bun');
    expect(ids(programTable(TREE, 'cpu', new Set(), true))).toContain('word:nix|typecheck');
    // one base for both views: the processor time of the kinds, with "Not told apart" counted and given its percent
    const cpuRows = programTable(TREE, 'cpu', new Set());
    const all = 2_400 + 1_460;
    expect(row(cpuRows, 'word:bun').ownFrac).toBeCloseTo((1_300 + 2_300) / all, 5);
    expect(row(cpuRows, 'word:#told').sharePct).toBe(`${String(Math.round(((23 + 79) / all) * 100))}%`);
    expect(row(cpuRows, 'word:#told').ownFrac).toBeCloseTo((23 + 79) / all, 5);
    // a program typed: only the rows that match, with their full numbers, no "Not told apart"
    const hit = programTable(TREE, 'time', new Set(), false, programMatch(filter({ program: 'nix' })));
    expect(ids(hit)).toEqual(['word:nix']);
    expect(nbsp(hit[0]?.cpu)).toBe('38 s');
    expect(hit[0]?.sharePct).toBe(row(programTable(TREE, 'time', new Set()), 'word:nix').sharePct);
    expect(programTable(treeOf(), 'time', new Set())).toEqual([]);
    const flat = programTable(treeOf(group([node(['bash'], { selfMs: 0, cpuMs: 0 })])), 'time', new Set());
    expect(flat.map(each => [each.ownFrac, each.sharePct])).toEqual([[0, '0%']]);
  });
});

describe('the one quiet line of a phone', () => {
  it('gives the other numbers of a row, leaves out what is not there, and has no "itself" for a kind', () => {
    const rows = treeTable(
      TREE,
      'time',
      open('kind:typecheck', 'typecheck|direnv', 'typecheck|direnv>bash', 'typecheck|direnv>bash>nix'),
    );
    expect(nbsp(numbersLine(row(rows, 'typecheck|direnv>bash>nix')))).toBe(
      'itself 8 min · processor 38 s · 380 MB · 12 runs',
    );
    expect(nbsp(numbersLine(row(rows, 'kind:typecheck')))).toBe('processor 24 min · 1.8 GB · 12 runs');
    expect(nbsp(numbersLine(row(rows, 'typecheck|#told')))).toBe('processor 23 s');
    const one = treeTable(treeOf(group([node(['bash'], { runs: 1 })])), 'time', open('kind:build'));
    expect(numbersLine(row(one, 'build|bash'))).toContain('1 run');
    expect(numbersLine(row(one, 'build|bash'))).not.toContain('1 runs');
  });
});
