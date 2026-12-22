import { describe, expect, it } from 'bun:test';
import {
  awayLine,
  awayText,
  buildTree,
  EMPTY_TEXT,
  filterSummary,
  filterTree,
  firstOpen,
  groupId,
  isFiltered,
  kindIsOn,
  kindName,
  legendLine,
  NO_FILTER,
  notTold,
  numbersLine,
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
const row = (rows: readonly TreeRow[], id: string): TreeRow => {
  const found = rows.find(each => each.id === id);
  if (found === undefined) throw new Error(`no row ${id} in ${ids(rows).join(', ')}`);
  return found;
};
const ALL_KINDS: readonly CommandGroup[] = ['typecheck', 'test', 'build'];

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

  it('keeps the kinds that are on, and with a program typed the matching stacks and the stacks above them, with the kind’s processor time following', () => {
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
  it('says what can happen outside the ferret in one quiet line, never on a row', () => {
    expect(awayText(12, 17)).toBe(
      'nix, docker, ssh and aws can have work done outside the ferret (12 of 17 runs used one of them). That part is not measured.',
    );
    expect(awayLine(TREE)).toBe(awayText(12, 17));
    expect(awayLine(treeOf(group([node(['bash'])])))).toBeUndefined();
  });

  it('says the answer in one sentence: the kind, then up to three programs by the time they had nothing running under them', () => {
    expect(nbsp(treeSentence(TREE))).toBe('Type checks took 48 min: bun itself about 31 min, nix 8 min, direnv 4 min.');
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
    expect(filtered).toBe('Type checks and tests took 1 h 9 min: bun itself about 49 min, nix 8 min, direnv 4 min.');
    // nothing was alone, or only the meter's own words: just the time
    expect(nbsp(treeSentence(treeOf(group([node(['other'], { selfMs: 5_000 }), node(['bash'], { selfMs: 0 })]))))).toBe(
      'Builds took 10 s.',
    );
  });

  it('gives the closed fold its one line', () => {
    expect(treeSummary(TREE, false)).toBe('Not measured here: the call meter is not running.');
    expect(treeSummary(treeOf(), true)).toBe('Measured from now on.');
    expect(nbsp(treeSummary(TREE, true))).toStartWith('Type checks took 48 min: bun itself about 31 min');
    expect(EMPTY_TEXT).toContain('Commands show up here as the ferret works.');
  });

  it('says what the bars and numbers are, once, for each view and order', () => {
    expect(legendLine('time', 'kind')).toContain('Solid bar: about the time');
    expect(legendLine('cpu', 'kind')).toStartWith('Solid bar: processor time of the program itself');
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

  it('opens every row while a program is typed, so a hit shows in its place', () => {
    const shown = filterTree(TREE, filter({ program: 'bun' }));
    const rows = treeTable(shown, 'time', new Set(), true);
    expect(ids(rows).some(id => id.endsWith('>bun'))).toBe(true);
    expect(ids(rows)).toContain('kind:test');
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
