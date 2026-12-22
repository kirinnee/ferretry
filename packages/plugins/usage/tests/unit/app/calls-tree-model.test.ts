import { describe, expect, it } from 'bun:test';
import {
  awayLine,
  awayText,
  buildTree,
  EMPTY_TEXT,
  filterLine,
  filterTree,
  firstOpen,
  groupId,
  isFiltered,
  kindName,
  legendLine,
  NO_FILTER,
  notTold,
  programTable,
  type TreeFilter,
  type TreeRow,
  treeFootnote,
  treeSentence,
  treeSummary,
  treeTable,
  wordLabel,
} from '../../../app/features/time/calls-tree-model.ts';
import type { CommandTree, TreeGroup, TreeNode } from '../../../contract/index.ts';
import { TREE } from './support/time-calls.ts';

const nbsp = (text: string | undefined) => (text ?? '').replaceAll('\u00a0', ' ');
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
const group = (nodes: TreeNode[], over: Partial<TreeGroup> = {}): TreeGroup => ({
  group: 'build',
  runs: 1,
  wallMs: 10_000,
  cpuMs: nodes.reduce((sum, each) => sum + each.cpuMs, 0),
  away: 0,
  nodes,
  ...over,
});
const treeOf = (...groups: TreeGroup[]): CommandTree => ({ groups, unmeasured: 0, leftOut: 0 });
const filter = (over: Partial<TreeFilter>): TreeFilter => ({ ...NO_FILTER, ...over });
const ids = (rows: readonly TreeRow[]): string[] => rows.map(row => row.id);
const open = (...each: string[]): ReadonlySet<string> => new Set(each);

describe('what the kinds and words are called', () => {
  it('names every meter word a person reads, and the rest as themselves', () => {
    expect(wordLabel('nix')).toBe('nix');
    expect(wordLabel('other')).toBe('Other programs');
    expect(wordLabel('short')).toBe('Programs too quick to see, and the last seconds of ended ones');
    expect(kindName('typecheck')).toBe('Type checks');
    expect(kindName('ferret')).toBe('Waiting for other ferrets');
  });
});

describe('the filter', () => {
  it('knows when something is filtered, and says what it shows', () => {
    expect(isFiltered(NO_FILTER)).toBe(false);
    expect(isFiltered(filter({ program: '  ' }))).toBe(false);
    expect(isFiltered(filter({ program: 'nix' }))).toBe(true);
    expect(isFiltered(filter({ kinds: new Set(['test' as const]) }))).toBe(true);
    expect(filterLine(NO_FILTER)).toBeUndefined();
    expect(filterLine(filter({ kinds: new Set(['test' as const, 'typecheck' as const]) }))).toBe(
      'Showing tests and type checks. The sentence and the shares follow it.',
    );
    expect(filterLine(filter({ program: ' nix ' }))).toBe(
      'Showing all kinds of work, programs named “nix”. The sentence and the shares follow it.',
    );
    expect(filterLine(filter({ kinds: new Set(['test' as const]), program: 'bun' }))).toBe(
      'Showing tests, programs named “bun”. The sentence and the shares follow it.',
    );
  });

  it('keeps the ticked kinds, and with a program typed the matching stacks and the stacks above them, with the kind’s processor time following', () => {
    expect(filterTree(TREE, NO_FILTER)).toEqual(TREE);
    expect(filterTree(TREE, filter({ kinds: new Set(['test' as const]) })).groups.map(each => each.group)).toEqual([
      'test',
    ]);
    const nix = filterTree(TREE, filter({ program: 'NIX' }));
    expect(nix.groups.map(each => each.group)).toEqual(['typecheck']); // tests ran no nix: gone
    const kept = (nix.groups[0] as TreeGroup).nodes.map(each => each.words.join('>'));
    expect(kept).toEqual(['direnv', 'direnv>bash', 'direnv>bash>nix']); // the place of the hit stays clear; what nix started does not
    expect((nix.groups[0] as TreeGroup).cpuMs).toBe(2_000 + 1_000 + 38_000); // and the totals follow
    expect((nix.groups[0] as TreeGroup).wallMs).toBe(typecheck.wallMs);
    expect(notTold(nix.groups[0] as TreeGroup)).toBe(0);
    // what a person reads for a word matches too
    expect(filterTree(TREE, filter({ program: 'quick' })).groups.map(each => each.group)).toEqual(['typecheck']);
    expect(filterTree(TREE, filter({ program: 'zzz' })).groups).toEqual([]);
  });
});

describe('the words over the table', () => {
  it('says what ran outside the ferret in one wording, for a kind and for the table', () => {
    expect(awayText(9, 30)).toBe(
      'In 9 of 30 runs nix, docker, ssh or aws did work outside the ferret. That work is not measured here.',
    );
    expect(awayLine(TREE)).toBe(awayText(3, 17));
    expect(awayLine(treeOf(group([node(['bash'])])))).toBeUndefined();
  });

  it('says the answer in one sentence about the biggest kind, or about the kinds in the filter', () => {
    expect(nbsp(treeSentence(TREE))).toBe('Type checks took 48 min. bun itself: about 31 min of it.');
    expect(treeSentence(treeOf())).toBeUndefined();
    // two programs that wait are named together, a program that only waited is not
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
    expect(nbsp(treeSentence(waiting))).toBe('Type checks took 48 min. direnv and nix themselves: about 12 min of it.');
    const filtered = nbsp(treeSentence(TREE, filter({ kinds: new Set(['test' as const, 'typecheck' as const]) })));
    expect(filtered.startsWith('Type checks and tests took 1 h 9 min.')).toBe(true);
    // nothing was alone, or only the meter's own words: just the time
    expect(nbsp(treeSentence(treeOf(group([node(['other'], { selfMs: 5_000 }), node(['bash'], { selfMs: 0 })]))))).toBe(
      'Builds took 10 s.',
    );
  });

  it('gives the closed fold its one line', () => {
    expect(treeSummary(TREE, false)).toBe('Not measured here: the call meter is not running.');
    expect(treeSummary(treeOf(), true)).toBe('Measured from now on.');
    expect(nbsp(treeSummary(TREE, true))).toBe('Type checks took 48 min. bun itself: about 31 min of it.');
    expect(EMPTY_TEXT).toContain('Commands show up here as the ferret works.');
  });

  it('says what the bars and numbers are, once, for each view and order', () => {
    expect(legendLine('time', 'kind')).toContain('Solid bar');
    expect(legendLine('cpu', 'kind')).toStartWith('Bar: processor time');
    expect(legendLine('time', 'program')).toContain('over all kinds of work');
    expect(legendLine('cpu', 'program')).toContain('over all kinds of work');
  });

  it('counts what the tree could not cover', () => {
    expect(treeFootnote(TREE)).toBe('2 long shell runs have no tree (too short, shared or not measured).');
    expect(treeFootnote({ groups: [], unmeasured: 0, leftOut: 3 })).toBe('3 shorter shell runs are not in it.');
    expect(treeFootnote({ groups: [], unmeasured: 1, leftOut: 2 })).toBe(
      '1 long shell runs have no tree (too short, shared or not measured); 2 shorter shell runs are not in it.',
    );
    expect(treeFootnote({ groups: [], unmeasured: 0, leftOut: 0 })).toBeUndefined();
  });
});

describe('the stacks as a tree', () => {
  it('builds a parent no stack names from what is under it, and adds up processor time but not time or memory', () => {
    const built = buildTree([
      node(['nix', 'bun'], { cpuMs: 5_000, seenMs: 9_000, selfMs: 9_000, peakBytes: 7, runs: 3 }),
      node(['nix', 'git'], { cpuMs: 1_000, seenMs: 4_000, peakBytes: 9, runs: 1 }),
    ]);
    expect(built).toHaveLength(1);
    const top = built[0];
    expect(top?.words).toEqual(['nix']);
    expect(top?.cpuMs).toBe(6_000);
    expect(top?.seenMs).toBe(9_000);
    expect(top?.selfMs).toBe(0);
    expect(top?.peak).toBe(9);
    expect(top?.runs).toBe(3);
    expect(top?.kids.map(kid => kid.words.join('>'))).toEqual(['nix>bun', 'nix>git']);
  });

  it('counts what no stack holds as not told apart, never below zero', () => {
    expect(notTold(typecheck)).toBe(23_000);
    expect(notTold(group([node(['bash'], { cpuMs: 9_000 })], { cpuMs: 4_000 }))).toBe(0);
  });
});

describe('the table of kinds', () => {
  it('opens the biggest kind one level and nothing else, and shows each kind with its numbers and the outside-work mark', () => {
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
    });
    expect(nbsp(head.time)).toBe('48 min');
    expect(head.memory).toBe('1.8 GB');
    expect(head.away).toBe(awayText(3, 12));
    expect(program).toMatchObject({ kind: 'node', depth: 1, label: 'direnv', openable: true, open: false });
    expect(told).toMatchObject({
      kind: 'not-told',
      label: 'Not told apart',
      openable: false,
      sharePct: '–',
      time: '–',
    });
    expect(nbsp(told.cpu)).toBe('23 s');
    expect(other.away).toBeUndefined();
    expect(other.open).toBe(false);
  });

  it('shows what a program started when its row is open, longest first, and a leaf row open does not add rows', () => {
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
    const bun = rows.find(row => row.id === 'typecheck|direnv>bash>nix>bun') as TreeRow;
    expect(bun).toMatchObject({ depth: 4, openable: true, label: 'bun' });
    const short = rows.find(row => row.id.endsWith('>short')) as TreeRow;
    expect(short.label).toBe('Programs too quick to see, and the last seconds of ended ones');
    const git = rows.find(row => row.id.endsWith('nix>git')) as TreeRow;
    expect(git.open).toBe(false);
    // a leaf can be open (a phone shows its numbers), and it adds no rows
    const leaf = treeTable(TREE, 'time', open('kind:typecheck', 'typecheck|direnv>bash>nix>git'));
    expect((leaf.find(row => row.id.endsWith('nix>git')) as TreeRow | undefined)?.open ?? true).toBe(true);
    expect(ids(treeTable(TREE, 'time', open('kind:typecheck'))).length).toBe(ids(leaf).length);
  });

  it('draws every row inside the table’s scale: solid for the time on its own, striped for the time in what it started', () => {
    const rows = treeTable(TREE, 'time', open('kind:typecheck', 'kind:test'));
    for (const row of rows) {
      expect(row.ownFrac).toBeGreaterThanOrEqual(0);
      expect(row.ownFrac + row.waitFrac).toBeLessThanOrEqual(1.0001);
    }
    const head = rows.find(row => row.id === 'kind:typecheck') as TreeRow;
    expect(head.ownFrac).toBeCloseTo(46 / 48, 1); // typecheck own: 46 of 48 min
    expect(head.waitFrac).toBeCloseTo(2 / 48, 3); // 48 min of runs, 46 of them on its own
    const nix = treeTable(TREE, 'time', open('kind:typecheck', 'typecheck|direnv', 'typecheck|direnv>bash')).find(
      row => row.id === 'typecheck|direnv>bash>nix',
    ) as TreeRow;
    expect(nix.ownFrac).toBeCloseTo(8 / 48, 3);
    expect(nix.waitFrac).toBeCloseTo(37 / 48, 3); // nix was alive 45 min: 8 on its own, 37 in what it started
  });

  it('sorts by processor time with one solid bar, and a kind with no time or processor draws nothing', () => {
    const rows = treeTable(TREE, 'cpu', open('kind:typecheck', 'kind:test'));
    expect(ids(rows).filter(id => id.startsWith('kind:'))).toEqual(['kind:test', 'kind:typecheck']);
    expect(rows.every(row => row.waitFrac === 0)).toBe(true);
    const told = rows.find(row => row.id === 'typecheck|#told') as TreeRow;
    expect(told.sharePct).not.toBe('–');
    const empty = treeTable(
      treeOf(group([node(['bash'], { seenMs: 0, selfMs: 0, cpuMs: 0 })], { wallMs: 0, cpuMs: 0 })),
      'time',
      open('kind:build'),
    );
    expect(empty.map(row => [row.ownFrac, row.waitFrac, row.sharePct])).toEqual([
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
    const more = many.find(row => row.id.endsWith('#more')) as TreeRow;
    expect(more).toMatchObject({
      kind: 'more',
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

  it('opens every row while a program is typed, so a hit shows in its place', () => {
    const shown = filterTree(TREE, filter({ program: 'bun' }));
    const rows = treeTable(shown, 'time', new Set(), true);
    expect(ids(rows).some(id => id.endsWith('>bun'))).toBe(true);
    expect(ids(rows)).toContain('kind:test');
  });

  it('holds the rule on every kind: its programs plus "not told apart" never show more processor time than the kind used', () => {
    for (const each of TREE.groups) {
      const held = each.nodes.reduce((sum, one) => sum + one.cpuMs, 0);
      expect(held + notTold(each)).toBe(Math.max(held, each.cpuMs));
      expect(held).toBeLessThanOrEqual(each.cpuMs);
    }
  });
});

describe('the table of programs', () => {
  it('lists one row per program over all kinds by the time it had nothing running under it, and opens to the kinds', () => {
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
    const [bun] = rows as [TreeRow];
    expect(bun).toMatchObject({ kind: 'program', label: 'bun', time: '–', runs: '12', openable: true });
    expect(nbsp(bun.own)).toBe('49 min'); // 31 min in type checks and 18 in tests: never the minutes of what it waited for
    expect(bun.memory).toBe('2.4 GB'); // the largest, not a sum
    const told = rows.at(-1) as TreeRow;
    expect(told).toMatchObject({ kind: 'not-told', label: 'Not told apart', own: '–' });
    expect(nbsp(told.cpu)).toBe('1.7 min'); // 23 s in type checks and 79 s in tests
    const opened = programTable(TREE, 'time', open('word:bun'));
    expect(ids(opened).slice(0, 3)).toEqual(['word:bun', 'word:bun|typecheck', 'word:bun|test']);
    const inKind = opened[1] as TreeRow;
    expect(inKind).toMatchObject({ kind: 'in-kind', label: 'Type checks', depth: 1, openable: false });
    expect(nbsp(inKind.own)).toBe('31 min');
    expect(nbsp((opened[2] as TreeRow).own)).toBe('18 min');
  });

  it('sorts by processor time, opens every row while a program is typed, and is empty for an empty tree', () => {
    const rows = programTable(TREE, 'cpu', new Set());
    expect((rows[0] as TreeRow).id).toBe('word:bun');
    expect(ids(programTable(TREE, 'cpu', new Set(), true))).toContain('word:nix|typecheck');
    expect(programTable(treeOf(), 'time', new Set())).toEqual([]);
    const flat = programTable(treeOf(group([node(['bash'], { selfMs: 0, cpuMs: 0 })])), 'time', new Set());
    expect(flat.map(row => [row.ownFrac, row.sharePct])).toEqual([[0, '0%']]);
  });
});
