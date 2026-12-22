import { describe, expect, test } from 'bun:test';
import type { CallMeterRow, CallTreeStack, CallWord } from '@ferretry/plugin-terminals/contract';
import { CommandTreeSchema, TIME_CALLS_LIMITS } from '../../../contract/index.ts';
import { emptyRuns, recordRun, type RunRecord } from '../../../daemon/lib/time/calls.ts';
import { commandTree } from '../../../daemon/lib/time/calls-tree.ts';

const stack = (
  words: CallWord[],
  cpuMs: number,
  seenMs: number,
  selfMs: number,
  peakBytes: number | null = null,
): CallTreeStack => ({
  words,
  cpuMs,
  seenMs,
  selfMs,
  peakBytes,
});
const reading = (offset: number, tree: CallTreeStack[] | null, over: Partial<CallMeterRow> = {}): CallMeterRow => ({
  offset,
  start: 0,
  end: 1,
  cpuMs: tree === null ? null : tree.reduce((n, s) => n + s.cpuMs, 0) + 5,
  peakBytes: 1,
  seenMs: 1,
  how: tree === null ? 'none' : 'seen',
  why: null,
  tree,
  away: tree === null ? null : false,
  ...over,
});
const shell = (offset: number, group: RunRecord['group'], ms: number) =>
  ({ tool: 'Bash', group, from: offset, ms, failed: false, offset, waiting: false }) as const;

describe('the command tree of one ferret', () => {
  test('adds the stacks of the measured runs by kind, biggest time first, with runs, largest memory and away', () => {
    const runs = emptyRuns();
    recordRun(runs, shell(1, 'typecheck', 40_000));
    recordRun(runs, shell(2, 'typecheck', 8_000));
    recordRun(runs, shell(3, 'test', 5_000));
    const readings = new Map([
      [
        1,
        reading(1, [stack(['nix'], 100, 40_000, 9_000, 500), stack(['nix', 'bun'], 900, 31_000, 31_000, 2_000)], {
          away: true,
        }),
      ],
      [2, reading(2, [stack(['nix'], 50, 8_000, 1_000, null), stack(['nix', 'bun'], 400, 6_000, 6_000, null)])],
      [3, reading(3, [stack(['bun'], 30, 5_000, 5_000, 70)])],
    ]);
    const tree = commandTree(runs, readings);
    expect(CommandTreeSchema.parse(tree)).toEqual(tree);
    expect(tree.groups.map(g => [g.group, g.runs, g.wallMs, g.cpuMs, g.away])).toEqual([
      ['typecheck', 2, 48_000, 1_460, 1],
      ['test', 1, 5_000, 35, 0],
    ]);
    expect(tree.groups[0]?.nodes).toEqual([
      { words: ['nix'], cpuMs: 150, seenMs: 48_000, selfMs: 10_000, peakBytes: 500, runs: 2 },
      { words: ['nix', 'bun'], cpuMs: 1_300, seenMs: 37_000, selfMs: 37_000, peakBytes: 2_000, runs: 2 },
    ]);
    expect(tree).toMatchObject({ unmeasured: 0, leftOut: 0 });
  });

  test('keeps a program that mostly waits (long time, little CPU) above many small ones', () => {
    const runs = emptyRuns();
    recordRun(runs, shell(1, 'build', 100_000));
    const many = Array.from({ length: 45 }, (_, i) => stack(['git', 'rg'] as CallWord[], 1, 1, 1, i === 0 ? 3 : null));
    const distinct: CallTreeStack[] = (
      ['bash', 'sh', 'zsh', 'fish', 'dash', 'node', 'deno', 'npm', 'pnpm', 'yarn'] as CallWord[]
    ).flatMap(a => (['git', 'rg', 'fd', 'gh', 'docker'] as CallWord[]).map(b => stack([a, b], 10, 20, 5, 1)));
    const tree = commandTree(
      runs,
      new Map([[1, reading(1, [stack(['nix'], 1, 99_000, 90_000), ...many.slice(0, 1), ...distinct])]]),
    );
    const nodes = tree.groups[0]?.nodes ?? [];
    expect(nodes).toHaveLength(TIME_CALLS_LIMITS.treeNodes);
    expect(nodes[0]?.words).toEqual(['nix']);
    const other = nodes.find(n => n.words.join('>') === 'other');
    // 52 stacks in: the 39 largest stay, the other 13 are one `other`: the CPU adds up, the time is the longest of them
    expect(other).toMatchObject({ cpuMs: 121, seenMs: 20, selfMs: 5, peakBytes: 3, runs: 1 });
    expect(nodes.reduce((n, node) => n + node.cpuMs, 0)).toBe(1 + 1 + 500);
  });

  test('folds a stack the meter already called `other` into the one `other` when there are too many', () => {
    const runs = emptyRuns();
    recordRun(runs, shell(1, 'build', 1_000));
    const words: CallWord[] = ['bash', 'sh', 'zsh', 'fish', 'dash', 'node', 'deno', 'npm', 'pnpm', 'yarn', 'git', 'rg'];
    const stacks = [
      stack(['other'], 4_000, 900, 100, 9),
      ...words.flatMap(a => (['git', 'rg', 'fd', 'gh'] as CallWord[]).map(b => stack([a, b], 3_000, 800, 80, null))),
    ];
    const nodes = commandTree(runs, new Map([[1, reading(1, stacks)]])).groups[0]?.nodes ?? [];
    expect(nodes.filter(n => n.words.join('>') === 'other')).toHaveLength(1);
    expect(nodes).toHaveLength(TIME_CALLS_LIMITS.treeNodes - 1); // the 38 largest, and `other` that took the rest and its own
    expect(nodes.reduce((n, node) => n + node.cpuMs, 0)).toBe(4_000 + 48 * 3_000);
  });

  test('counts a kept run without a tree as unmeasured, never as zero, and the timed runs it left out', () => {
    const runs = emptyRuns();
    for (const [offset, group] of [
      [1, 'test'],
      [2, 'test'],
      [3, 'test'],
      [4, 'test'],
    ] as const)
      recordRun(runs, shell(offset, group, 9_000));
    recordRun(runs, { ...shell(5, 'test', 100), tool: 'mcp__x__y' }); // not a shell run
    (runs.tools.get('Bash') as { known: number }).known += 7; // seven more timed shell runs the kept list does not hold
    const readings = new Map<number, CallMeterRow>([
      [1, reading(1, null)],
      [2, reading(2, [stack(['bash'], 1, 1, 1)], { how: 'shared' })],
      [3, reading(3, [stack(['bash'], 1, 1, 1)], { cpuMs: null })],
      [4, reading(4, [stack(['bash'], 10, 9_000, 9_000)], { tree: null })],
    ]);
    expect(commandTree(runs, readings)).toEqual({ groups: [], unmeasured: 4, leftOut: 7 });
    expect(commandTree(runs, undefined)).toEqual({ groups: [], unmeasured: 4, leftOut: 7 });
  });
});
