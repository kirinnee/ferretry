import { describe, expect, it } from 'bun:test';
import type { CommandTree, TreeGroup, TreeNode } from '../../../contract/index.ts';
import {
  awayNote,
  buildTree,
  groupLine,
  notTold,
  treeFootnote,
  treeRows,
  treeSentence,
  treeSummary,
  wordLabel,
} from '../../../app/features/time/calls-tree-model.ts';
import { TREE } from './support/time-calls.ts';

const nbsp = (text: string | undefined) => (text ?? '').replaceAll('\u00a0', ' ');
const typecheck = TREE.groups[0] as TreeGroup;
const test = TREE.groups[1] as TreeGroup;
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
  wallMs: 120_000,
  cpuMs: 10_000,
  away: 0,
  nodes,
  ...over,
});

describe('usage#0 Time: the command tree says', () => {
  it('one plain sentence about the kind that took most time: the programs that spent most on their own', () => {
    expect(nbsp(treeSentence(TREE))).toBe(
      'bun alone took at least 31 min of the 48 min spent on type checks. What ran on another computer is not measured.',
    );
    // two programs when the first is under half of what was spent on their own
    const two = group(
      [node(['nix'], { selfMs: 60_000 }), node(['nix', 'bun'], { selfMs: 50_000 }), node(['git'], { selfMs: 30_000 })],
      {
        wallMs: 600_000,
      },
    );
    expect(nbsp(treeSentence({ groups: [two], unmeasured: 0, leftOut: 0 }))).toBe(
      'nix and bun alone took at least 1.8 min of the 10 min spent on builds.',
    );
    // nothing had a time of its own: only the kind's time is said
    expect(
      nbsp(
        treeSentence({
          groups: [group([node(['nix'], { selfMs: 0 })], { wallMs: 90_000 })],
          unmeasured: 0,
          leftOut: 0,
        }),
      ),
    ).toBe('1.5 min went to builds.');
    expect(treeSentence({ groups: [], unmeasured: 3, leftOut: 0 })).toBeUndefined();
  });

  it('a closed line that is true when there is nothing to say', () => {
    expect(treeSummary(TREE, true)).toBe(treeSentence(TREE) as string);
    expect(treeSummary({ groups: [], unmeasured: 2, leftOut: 0 }, true)).toBe('No command was measured yet.');
    expect(treeSummary({ groups: [], unmeasured: 0, leftOut: 0 }, true)).toBe('No commands yet.');
    expect(treeSummary(TREE, false)).toBe('Not measured here: the call meter is not running.');
  });

  it('words a person reads, and the programs the meter could not name', () => {
    expect(wordLabel('nix')).toBe('nix');
    expect(wordLabel('other')).toBe('other programs');
    expect(wordLabel('short')).toBe('programs too quick to see');
  });

  it('builds the tree from the stacks: a parent no stack names is made from what is under it', () => {
    const built = buildTree([
      node(['nix', 'bun'], { cpuMs: 5_000, seenMs: 9_000, selfMs: 700, peakBytes: 3_000, runs: 4 }),
      node(['nix', 'git'], { cpuMs: 1_000, seenMs: 2_000, peakBytes: 9_000, runs: 2 }),
    ]);
    expect(built).toHaveLength(1);
    expect(built[0]).toMatchObject({ words: ['nix'], cpuMs: 6_000, seenMs: 9_000, selfMs: 0, peak: 9_000, runs: 4 });
    expect(built[0]?.kids.map(kid => kid.words.join('>'))).toEqual(['nix>bun', 'nix>git']);
    // a stack that has its own numbers keeps them and adds what is under it
    const own = buildTree([
      node(['nix'], { cpuMs: 100, seenMs: 50_000, peakBytes: 5 }),
      node(['nix', 'bun'], { cpuMs: 900, seenMs: 40_000, peakBytes: null }),
    ]);
    expect(own[0]).toMatchObject({ cpuMs: 1_000, seenMs: 50_000, peak: 5 });
  });

  it('lists the programs of a kind biggest first, opens one level at a time, and says "–" for a memory never measured', () => {
    const closed = treeRows(typecheck, 'time', new Set());
    expect(closed.map(row => [row.label, row.depth, row.openable, row.open])).toEqual([['direnv', 0, true, false]]);
    expect(closed[0]).toMatchObject({ time: '47 min', own: '4 min', cpu: '24 min', runs: '12', sharePct: '98%' });
    const all = treeRows(
      typecheck,
      'time',
      new Set(['direnv', 'direnv>bash', 'direnv>bash>nix', 'direnv>bash>nix>bun', 'direnv>bash>nix>git']),
    );
    expect(all.map(row => row.label)).toEqual(['direnv', 'bash', 'nix', 'bun', 'programs too quick to see', 'git']);
    expect(all.map(row => row.depth)).toEqual([0, 1, 2, 3, 4, 3]);
    expect(all.find(row => row.label === 'programs too quick to see')).toMatchObject({
      memory: '–',
      openable: false,
      sharePct: '0%',
    });
    expect(all.find(row => row.label === 'nix')?.memory).toBe('1.8 GB');
    // an open id that has nothing under it opens nothing
    const leaf = treeRows(
      typecheck,
      'time',
      new Set(['direnv', 'direnv>bash', 'direnv>bash>nix', 'direnv>bash>nix>git']),
    );
    expect(leaf.map(row => row.label)).toEqual(['direnv', 'bash', 'nix', 'bun', 'git']);
    expect(leaf.at(-1)).toMatchObject({ openable: false, open: false });
  });

  it('sorts by CPU when asked, and its share is the share of CPU', () => {
    const rows = treeRows(
      group([node(['nix'], { cpuMs: 9_000, seenMs: 100 }), node(['bun'], { cpuMs: 1, seenMs: 90_000 })], {
        cpuMs: 10_000,
        wallMs: 100_000,
      }),
      'cpu',
      new Set(),
    );
    expect(rows.map(row => row.label)).toEqual(['nix', 'bun']);
    expect(rows[0]).toMatchObject({ share: 0.9, sharePct: '90%' });
    expect(rows[1]?.sharePct).toBe('under 1%');
    expect(treeRows(group([node(['nix'])], { wallMs: 0, cpuMs: 0 }), 'time', new Set())[0]).toMatchObject({
      share: 0,
      sharePct: '0%',
    });
    // equal numbers keep a fixed order
    expect(treeRows(group([node(['nix']), node(['bash'])]), 'time', new Set()).map(row => row.label)).toEqual([
      'bash',
      'nix',
    ]);
  });

  it('says what no stack holds, the line over a kind, what ran elsewhere, and what the tree does not cover', () => {
    expect(notTold(typecheck)).toBe(23_000);
    expect(notTold(group([node(['nix'], { cpuMs: 20_000 })], { cpuMs: 10_000 }))).toBe(0);
    expect(nbsp(groupLine(typecheck))).toBe('12 runs · 48 min · CPU at least 24 min');
    expect(nbsp(groupLine(group([], { runs: 1, wallMs: 4_000, cpuMs: 2_000 })))).toBe('1 run · 4 s · CPU at least 2 s');
    expect(awayNote(test)).toBeUndefined();
    expect(awayNote(typecheck)).toBe(
      '3 of the 12 ran nix, docker, ssh or aws: what they did on another computer is built elsewhere, not measured.',
    );
    expect(awayNote(group([], { runs: 2, away: 2 }))).toBe(
      'All ran nix, docker, ssh or aws: what they did on another computer is built elsewhere, not measured.',
    );
    const none: CommandTree = { groups: [], unmeasured: 0, leftOut: 0 };
    expect(treeFootnote(none)).toBeUndefined();
    expect(treeFootnote({ ...none, unmeasured: 2 })).toBe(
      '2 long shell runs have no tree (too short, shared or not measured).',
    );
    expect(treeFootnote({ ...none, unmeasured: 2, leftOut: 5 })).toBe(
      '2 long shell runs have no tree (too short, shared or not measured); 5 shorter shell runs are not in it.',
    );
  });
});
