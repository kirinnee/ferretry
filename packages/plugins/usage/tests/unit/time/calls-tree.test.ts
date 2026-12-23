import { describe, expect, test } from 'bun:test';
import { CALL_WORDS, type CallMeterRow, type CallTreeStack, type CallWord } from '@ferretry/plugin-terminals/contract';
import { CommandTreeSchema, TIME_CALLS_LIMITS, TreeNodeSchema } from '../../../contract/index.ts';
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

describe('the words of the command tree', () => {
  test('every word the meter can say passes the schema, and no path, argument or command line does', () => {
    for (const word of CALL_WORDS)
      expect(
        TreeNodeSchema.safeParse({ words: [word], cpuMs: 0, seenMs: 0, selfMs: 0, peakBytes: null, runs: 1 }).success,
      ).toBe(true);
    for (const bad of ['secret) (tool', '/nix/store/x', 'bun test', 'A', '', 'a'.repeat(21)])
      expect(
        TreeNodeSchema.safeParse({ words: [bad], cpuMs: 0, seenMs: 0, selfMs: 0, peakBytes: null, runs: 1 }).success,
      ).toBe(false);
  });

  test("every word in an answer is one of the meter's closed words", () => {
    const runs = emptyRuns();
    recordRun(runs, shell(1, 'test', 9_000));
    const tree = commandTree(
      runs,
      new Map([[1, reading(1, [stack(['direnv', 'bash', 'nix'], 5, 9_000, 4_000), stack(['other'], 1, 1_000, 500)])]]),
    );
    const words = tree.groups.flatMap(group => [
      ...group.nodes.flatMap(node => node.words),
      ...group.alone.map(each => each.word),
    ]);
    expect(words.length).toBeGreaterThan(0);
    for (const word of words) expect(CALL_WORDS as readonly string[]).toContain(word);
  });
});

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
    expect(tree).toMatchObject({ unmeasured: 0, leftOut: 0, noEnd: 0 });
    // the time with nothing under it, once per run and word: nix 9 s of a 40 s run, bun 31 s; then 1 s and 6 s of the second
    expect(tree.groups[0]?.alone).toEqual([
      { word: 'bun', ms: 37_000 },
      { word: 'nix', ms: 10_000 },
    ]);
  });

  test('counts the same minute once per run and program, also with other runs in the kind; two programs side by side each keep theirs', () => {
    const runs = emptyRuns();
    recordRun(runs, shell(1, 'lint', 600_000)); // 10 minutes, bun three times side by side
    recordRun(runs, shell(2, 'lint', 300_000)); // 5 minutes, bun and git side by side
    for (let n = 3; n < 13; n++) recordRun(runs, shell(n, 'lint', 60_000)); // ten more runs in the kind
    const readings = new Map<number, CallMeterRow>([
      [
        1,
        reading(1, [
          stack(['bash', 'bun'], 10, 600_000, 600_000),
          stack(['bun'], 10, 600_000, 600_000),
          stack(['bash', 'nix', 'bun'], 10, 600_000, 600_000),
        ]),
      ],
      [2, reading(2, [stack(['bun'], 10, 300_000, 300_000), stack(['git'], 10, 300_000, 300_000)])],
    ]);
    for (let n = 3; n < 13; n++) readings.set(n, reading(n, [stack(['bun'], 1, 60_000, 20_000)]));
    const group = commandTree(runs, readings).groups[0];
    expect(group?.alone).toEqual([
      { word: 'bun', ms: 600_000 + 300_000 + 10 * 20_000 }, // 10 min once, 5 min once, and the ten small ones
      { word: 'git', ms: 300_000 }, // beside bun, it keeps its own five minutes
    ]);
    // the stacks keep their own numbers
    expect(group?.nodes.find(node => node.words.join('>') === 'bash>bun')?.selfMs).toBe(600_000);
  });

  test('never says a program had more time alone than its kind ran: on seeded random runs', () => {
    let seed = 11;
    const next = (): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) % 2_147_483_648;
      return Math.abs(seed) / 2_147_483_648;
    };
    const words = ['nix', 'bun', 'git', 'bash', 'direnv'] as const;
    for (let round = 0; round < 40; round++) {
      const runs = emptyRuns();
      const readings = new Map<number, CallMeterRow>();
      for (let n = 1; n <= 1 + Math.floor(next() * 8); n++) {
        recordRun(runs, shell(n, 'test', 1_000 + Math.floor(next() * 600_000)));
        const stacks = Array.from({ length: 1 + Math.floor(next() * 6) }, () =>
          stack(
            [words[Math.floor(next() * words.length)] as (typeof words)[number]],
            1,
            1,
            Math.floor(next() * 900_000),
          ),
        );
        readings.set(n, reading(n, stacks));
      }
      for (const group of commandTree(runs, readings).groups)
        for (const { word, ms } of group.alone)
          expect(ms <= group.wallMs ? '' : `${word} ${String(ms)} > ${String(group.wallMs)}`).toBe('');
    }
  });

  test('counts the shell runs whose end is not known', () => {
    const runs = emptyRuns();
    recordRun(runs, shell(1, 'test', 5_000));
    (runs.tools.get('Bash') as { endUnknown: number }).endUnknown += 3;
    expect(commandTree(runs, new Map()).noEnd).toBe(3);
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
    expect(commandTree(runs, readings)).toEqual({ groups: [], unmeasured: 4, leftOut: 7, noEnd: 0 });
    expect(commandTree(runs, undefined)).toEqual({ groups: [], unmeasured: 4, leftOut: 7, noEnd: 0 });
  });
});
