import type { CallWord } from '@ferretry/plugin-terminals/contract';
import type { CommandGroup, CommandTree, TreeGroup, TreeNode } from '../../../contract/index.ts';
import { TIME_CALLS_LIMITS } from '../../../contract/index.ts';
import { isShellTool } from '../context/tool-kind.ts';
import type { Readings, RunsFold } from './calls.ts';

/**
 * THE COMMAND TREE of one ferret: what ran INSIDE its shell commands, added up by kind of command and by stack of programs
 * (docs/call-meter.md, "The command tree"). Only the ferret's kept shell runs (its 1,000 longest) can have a tree, and only those the call
 * meter measured: a run without one is counted in `unmeasured`, never guessed. Numbers and the meter's closed words only.
 */

interface Item {
  readonly words: readonly CallWord[];
  cpuMs: number;
  seenMs: number;
  selfMs: number;
  peak: number | null;
  runs: number;
}
interface Acc {
  runs: number;
  wallMs: number;
  cpuMs: number;
  away: number;
  /** Per program, the time with nothing running under it, limited by the run's own time (see the contract's `alone`). */
  alone: Map<CallWord, number>;
  nodes: Map<string, Item>;
}

const OTHER: readonly CallWord[] = ['other'];
/** What ranks a stack: the longer of its time and its CPU, so a program that mostly waits (nix) is not lost behind one that works. */
const weight = (node: Item): number => Math.max(node.cpuMs, node.seenMs);
const isOther = (node: Item): boolean => node.words.join('>') === 'other';
const larger = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b);
const bigger = (a: Item, b: Item): number =>
  weight(b) - weight(a) || a.words.join('>').localeCompare(b.words.join('>'));

function add(acc: Acc, words: readonly CallWord[], part: Omit<TreeNode, 'words'>): void {
  const key = words.join('>');
  const node = acc.nodes.get(key) ?? { words, cpuMs: 0, seenMs: 0, selfMs: 0, peak: null, runs: 0 };
  node.cpuMs += part.cpuMs;
  node.seenMs += part.seenMs;
  node.selfMs += part.selfMs;
  node.peak = larger(node.peak, part.peakBytes);
  node.runs += part.runs;
  acc.nodes.set(key, node);
}

/** The largest stacks of a kind, and `other` for the rest (and for any stack the meter already called `other`): the sums add up, the time is the longest. */
function nodesOf(acc: Acc): TreeNode[] {
  const all = [...acc.nodes.values()].sort(bigger);
  const limit = TIME_CALLS_LIMITS.treeNodes;
  let shown = all;
  if (all.length > limit) {
    const head = all.slice(0, limit - 1);
    const merged = [...all.slice(limit - 1), ...head.filter(isOther)];
    const other: Item = { words: OTHER, cpuMs: 0, seenMs: 0, selfMs: 0, peak: null, runs: 0 };
    for (const node of merged) {
      other.cpuMs += node.cpuMs;
      other.seenMs = Math.max(other.seenMs, node.seenMs);
      other.selfMs = Math.max(other.selfMs, node.selfMs);
      other.peak = larger(other.peak, node.peak);
      other.runs = Math.max(other.runs, node.runs);
    }
    shown = [...head.filter(node => !isOther(node)), other].sort(bigger);
  }
  return shown.map(node => ({
    words: node.words,
    cpuMs: node.cpuMs,
    seenMs: node.seenMs,
    selfMs: node.selfMs,
    peakBytes: node.peak,
    runs: node.runs,
  }));
}

/**
 * WHAT ONE FERRET (or a whole pack) ADDS UP TO before it is cut: every kind's stacks with their exact sums, never cut to
 * {@link TIME_CALLS_LIMITS}.treeNodes. Every number in it only ever ADDS (a peak takes the larger), so two accumulators merge into the
 * exact sum of the runs under both, in any order: a pack is `finishTree(mergeTrees(...every ferret's accumulator))`, never a merge of
 * trees that were already cut.
 */
export interface TreeSum {
  readonly groups: ReadonlyMap<CommandGroup, Acc>;
  readonly unmeasured: number;
  readonly leftOut: number;
  readonly noEnd: number;
}

export const emptyTreeSum = (): TreeSum => ({ groups: new Map(), unmeasured: 0, leftOut: 0, noEnd: 0 });

const blank = (): Acc => ({ runs: 0, wallMs: 0, cpuMs: 0, away: 0, alone: new Map(), nodes: new Map() });

/** Step 1: ONE ferret's kept shell runs and the meter's readings, folded into a sum (not cut). */
export function foldTree(runs: RunsFold, readings: Readings): TreeSum {
  const groups = new Map<CommandGroup, Acc>();
  let unmeasured = 0;
  for (const run of runs.long) {
    const found = readings?.get(run.offset);
    if (found?.how !== 'seen' || found.tree === null || found.cpuMs === null) {
      unmeasured += 1;
      continue;
    }
    const acc = groups.get(run.group) ?? blank();
    acc.runs += 1;
    acc.wallMs += run.ms;
    acc.cpuMs += found.cpuMs;
    if (found.away === true) acc.away += 1;
    const here = new Map<CallWord, number>();
    for (const stack of found.tree) {
      const word = stack.words.at(-1) as CallWord;
      here.set(word, (here.get(word) ?? 0) + stack.selfMs);
    }
    for (const [word, ms] of here) acc.alone.set(word, (acc.alone.get(word) ?? 0) + Math.min(ms, run.ms)); // stacks side by side: never more than the run's own time
    for (const stack of found.tree)
      add(acc, stack.words, {
        cpuMs: stack.cpuMs,
        seenMs: stack.seenMs,
        selfMs: stack.selfMs,
        peakBytes: stack.peakBytes,
        runs: 1,
      });
    groups.set(run.group, acc);
  }
  const shellRuns = [...runs.tools].reduce((sum, [tool, stat]) => sum + (isShellTool(tool) ? stat.known : 0), 0);
  return {
    groups,
    unmeasured,
    leftOut: Math.max(0, shellRuns - runs.long.length),
    noEnd: [...runs.tools].reduce((total, [tool, stat]) => total + (isShellTool(tool) ? stat.endUnknown : 0), 0),
  };
}

/** Step 2: the exact sum of any number of sums. A NEW sum: the ones it was made of (some kept in memory) are never touched. */
export function mergeTrees(sums: readonly TreeSum[]): TreeSum {
  const groups = new Map<CommandGroup, Acc>();
  let unmeasured = 0;
  let leftOut = 0;
  let noEnd = 0;
  for (const one of sums) {
    unmeasured += one.unmeasured;
    leftOut += one.leftOut;
    noEnd += one.noEnd;
    for (const [group, from] of one.groups) {
      const into = groups.get(group) ?? blank();
      into.runs += from.runs;
      into.wallMs += from.wallMs;
      into.cpuMs += from.cpuMs;
      into.away += from.away;
      for (const [word, ms] of from.alone) into.alone.set(word, (into.alone.get(word) ?? 0) + ms);
      for (const node of from.nodes.values())
        add(into, node.words, {
          cpuMs: node.cpuMs,
          seenMs: node.seenMs,
          selfMs: node.selfMs,
          peakBytes: node.peak,
          runs: node.runs,
        });
      groups.set(group, into);
    }
  }
  return { groups, unmeasured, leftOut, noEnd };
}

/** Step 3: the answer, cut to the page's limits: each kind's largest stacks and `other`, the kinds longest first. */
export function finishTree(sum: TreeSum): CommandTree {
  const rows = [...sum.groups].map(
    ([group, acc]): TreeGroup => ({
      group,
      runs: acc.runs,
      wallMs: acc.wallMs,
      cpuMs: acc.cpuMs,
      away: acc.away,
      alone: [...acc.alone]
        .filter(([, ms]) => ms > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([word, ms]) => ({ word, ms })),
      nodes: nodesOf(acc),
    }),
  );
  return {
    groups: rows.sort((a, b) => b.wallMs - a.wallMs || a.group.localeCompare(b.group)),
    unmeasured: sum.unmeasured,
    leftOut: sum.leftOut,
    noEnd: sum.noEnd,
  };
}

/** One ferret's tree: the three steps in a row. */
export const commandTree = (runs: RunsFold, readings: Readings): CommandTree => finishTree(foldTree(runs, readings));
