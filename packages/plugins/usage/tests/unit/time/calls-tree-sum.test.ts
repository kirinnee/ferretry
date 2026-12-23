import { describe, expect, test } from 'bun:test';
import { CALL_WORDS, type CallMeterRow, type CallTreeStack, type CallWord } from '@ferretry/plugin-terminals/contract';
import type { CommandGroup } from '../../../contract/index.ts';
import { emptyRuns, type RunRecord, type RunsFold } from '../../../daemon/lib/time/calls.ts';
import {
  commandTree,
  emptyTreeSum,
  finishTree,
  foldTree,
  mergeTrees,
  type TreeSum,
} from '../../../daemon/lib/time/calls-tree.ts';

/** A small seeded random: the same ferrets every run. */
const random = (seed: number) => {
  let state = seed;
  return (): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) % 2_147_483_648;
    return Math.abs(state) / 2_147_483_648;
  };
};

/** The meter's first twenty words: programs, the two of its own ("other" and "short") among them. */
const WORDS: readonly CallWord[] = CALL_WORDS.slice(0, 20);
const GROUPS: readonly CommandGroup[] = ['test', 'typecheck', 'build', 'git'];

interface Ferret {
  readonly runs: RunsFold;
  readonly readings: Map<number, CallMeterRow>;
}

/**
 * One invented ferret: its kept shell runs and the meter's readings. Offsets never repeat across ferrets (`base`), so the same runs can
 * be put into ONE fold and read as one ferret: that is the truth a pack sum must equal.
 */
function ferret(next: () => number, base: number, stacksMax: number): Ferret {
  const runs = emptyRuns();
  const readings = new Map<number, CallMeterRow>();
  const count = Math.floor(next() * 30);
  let endUnknown = 0;
  for (let at = 0; at < count; at += 1) {
    const offset = base + at;
    const record: RunRecord = {
      tool: 'Bash',
      group: GROUPS[Math.floor(next() * GROUPS.length)] as CommandGroup,
      from: offset,
      ms: 1 + Math.floor(next() * 600_000),
      failed: false,
      offset,
    };
    runs.long.push(record);
    if (next() < 0.15) endUnknown += 1;
    if (next() < 0.2) continue; // a run the meter has no reading for
    const stacks = new Map<string, CallTreeStack>();
    for (let i = 0; i < 1 + Math.floor(next() * stacksMax); i += 1) {
      const words = Array.from(
        { length: 1 + Math.floor(next() * 4) },
        () => WORDS[Math.floor(next() * WORDS.length)] as CallWord,
      );
      stacks.set(words.join('>'), {
        words,
        cpuMs: Math.floor(next() * 20_000),
        seenMs: Math.floor(next() * record.ms),
        selfMs: Math.floor(next() * record.ms),
        peakBytes: next() < 0.2 ? null : Math.floor(next() * 1e9),
      });
    }
    readings.set(offset, {
      offset,
      start: 0,
      end: 1,
      cpuMs: Math.floor(next() * 50_000),
      peakBytes: 1,
      seenMs: 1,
      how: next() < 0.1 ? 'none' : 'seen',
      why: null,
      tree: [...stacks.values()],
      away: next() < 0.3,
    });
  }
  // known runs are at least the kept ones, so no run is left out twice or none at all
  const known = count + Math.floor(next() * 4);
  runs.tools.set('Bash', { calls: known, failed: 0, endUnknown, known, sumMs: 0, slowestMs: 0, buckets: {} });
  return { runs, readings };
}

/** Every ferret's runs as ONE ferret's: what a single tree over all of them would be. */
function together(ferrets: readonly Ferret[]): Ferret {
  const runs = emptyRuns();
  const readings = new Map<number, CallMeterRow>();
  let known = 0;
  let endUnknown = 0;
  for (const each of ferrets) {
    runs.long.push(...each.runs.long);
    for (const [offset, row] of each.readings) readings.set(offset, row);
    const stat = each.runs.tools.get('Bash');
    known += stat?.known ?? 0;
    endUnknown += stat?.endUnknown ?? 0;
  }
  runs.tools.set('Bash', { calls: known, failed: 0, endUnknown, known, sumMs: 0, slowestMs: 0, buckets: {} });
  return { runs, readings };
}

const sumOf = (each: Ferret): TreeSum => foldTree(each.runs, each.readings);
const treeOfOne = (each: Ferret) => commandTree(each.runs, each.readings);
const shuffled = <T>(items: readonly T[], next: () => number): T[] => {
  const out = [...items];
  for (let at = out.length - 1; at > 0; at -= 1) {
    const to = Math.floor(next() * (at + 1));
    [out[at], out[to]] = [out[to] as T, out[at] as T];
  }
  return out;
};

describe('the exact sum of command trees', () => {
  test('a pack of one is that ferret’s own tree, and an empty pack is the empty tree', () => {
    const next = random(3);
    for (let round = 0; round < 40; round += 1) {
      const one = ferret(next, 0, 12);
      expect(finishTree(mergeTrees([sumOf(one)]))).toEqual(treeOfOne(one));
    }
    expect(finishTree(mergeTrees([]))).toEqual({ groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 });
    expect(finishTree(emptyTreeSum())).toEqual({ groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 });
  });

  test('a pack of many is the tree over all their runs together, in any order of merging, also with over 40 stacks', () => {
    const next = random(11);
    let over = 0;
    for (let round = 0; round < 40; round += 1) {
      const ferrets = Array.from({ length: 1 + Math.floor(next() * 7) }, (_, at) => ferret(next, at * 1_000, 70));
      const truth = treeOfOne(together(ferrets));
      if (truth.groups.some(group => group.nodes.length === 40)) over += 1;
      const sums = ferrets.map(sumOf);
      expect(finishTree(mergeTrees(sums))).toEqual(truth);
      for (let again = 0; again < 3; again += 1) expect(finishTree(mergeTrees(shuffled(sums, next)))).toEqual(truth);
      // merged in steps, left and right: a sum of sums is a sum
      const half = Math.floor(sums.length / 2);
      expect(finishTree(mergeTrees([mergeTrees(sums.slice(0, half)), mergeTrees(sums.slice(half))]))).toEqual(truth);
    }
    expect(over).toBeGreaterThan(5); // the rounds did cut at 40 stacks: the cut is made once, at the end
  });

  test('a merge makes a new sum: the ones it was made of, some kept in memory, never change', () => {
    const next = random(5);
    const ferrets = [ferret(next, 0, 20), ferret(next, 1_000, 20), ferret(next, 2_000, 20)];
    const sums = ferrets.map(sumOf);
    const before = sums.map(each => finishTree(each));
    mergeTrees(sums);
    mergeTrees(sums.slice(1));
    expect(sums.map(each => finishTree(each))).toEqual(before);
  });

  test('no number is above the truth: no stack, no program and no kind adds up to more than the runs under it', () => {
    const next = random(23);
    for (let round = 0; round < 25; round += 1) {
      const ferrets = Array.from({ length: 4 }, (_, at) => ferret(next, at * 1_000, 50));
      const pack = finishTree(mergeTrees(ferrets.map(sumOf)));
      const all = together(ferrets);
      const wall = new Map<string, number>();
      for (const run of all.runs.long) wall.set(run.group, (wall.get(run.group) ?? 0) + run.ms);
      for (const group of pack.groups) {
        expect(group.wallMs).toBeLessThanOrEqual(wall.get(group.group) ?? 0);
        // time with nothing running under a program: never more than the runs' own time
        for (const each of group.alone) expect(each.ms).toBeLessThanOrEqual(group.wallMs);
      }
    }
  });

  test('the counts of what has no tree add up over ferrets: not measured, left out by the 1,000 limit, no known end', () => {
    const next = random(31);
    const ferrets = Array.from({ length: 5 }, (_, at) => ferret(next, at * 1_000, 5));
    const pack = finishTree(mergeTrees(ferrets.map(sumOf)));
    const each = ferrets.map(treeOfOne);
    expect(pack.unmeasured).toBe(each.reduce((total, tree) => total + tree.unmeasured, 0));
    expect(pack.leftOut).toBe(each.reduce((total, tree) => total + tree.leftOut, 0));
    expect(pack.noEnd).toBe(each.reduce((total, tree) => total + tree.noEnd, 0));
  });
});

describe('what it costs: 40 ferrets of 1,000 runs each', () => {
  test('the sum, and the longest the loop is held in one step', () => {
    const ferrets = Array.from({ length: 40 }, (_, at): Ferret => {
      const runs = emptyRuns();
      const readings = new Map<number, CallMeterRow>();
      for (let i = 0; i < 1_000; i += 1) {
        const offset = at * 100_000 + i;
        runs.long.push({
          tool: 'Bash',
          group: GROUPS[i % GROUPS.length] as CommandGroup,
          from: offset,
          ms: 5_000 + i,
          failed: false,
          offset,
        });
        readings.set(offset, {
          offset,
          start: 0,
          end: 1,
          cpuMs: 900,
          peakBytes: 1,
          seenMs: 1,
          how: 'seen',
          why: null,
          tree: [
            {
              words: ['direnv', 'bash', 'nix', WORDS[i % 10] as CallWord],
              cpuMs: 100,
              seenMs: 4_000,
              selfMs: 2_000,
              peakBytes: 1_000,
            },
            {
              words: ['direnv', 'bash', WORDS[(i + 3) % 10] as CallWord],
              cpuMs: 50,
              seenMs: 3_000,
              selfMs: 1_000,
              peakBytes: 500,
            },
          ],
          away: false,
        });
      }
      runs.tools.set('Bash', {
        calls: 1_000,
        failed: 0,
        endUnknown: 0,
        known: 1_000,
        sumMs: 0,
        slowestMs: 0,
        buckets: {},
      });
      return { runs, readings };
    });
    const times: number[] = [];
    const timed = <T>(work: () => T): T => {
      const from = performance.now();
      const value = work();
      times.push(performance.now() - from);
      return value;
    };
    const sums = ferrets.map(each => timed(() => sumOf(each)));
    const folding = times.slice();
    const merged = timed(() => mergeTrees(sums));
    const merging = times.at(-1) as number;
    const tree = timed(() => finishTree(merged));
    const finishing = times.at(-1) as number;
    expect(tree.groups.length).toBeGreaterThan(0);
    const total = times.reduce((sum, each) => sum + each, 0);
    const longest = Math.max(...times);
    // the report: one line for the log of the run
    console.log(
      `COST 40 ferrets x 1000 runs: fold ${folding.reduce((a, b) => a + b, 0).toFixed(1)} ms in all (longest one ${Math.max(...folding).toFixed(1)} ms), merge ${merging.toFixed(1)} ms, finish ${finishing.toFixed(1)} ms, all ${total.toFixed(1)} ms, longest hold ${longest.toFixed(1)} ms`,
    );
    expect(longest).toBeLessThan(1_000);
  });
});
