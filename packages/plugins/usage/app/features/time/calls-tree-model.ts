/**
 * WHAT THE COMMAND TREE SAYS, as words and numbers. Pure and total: one `CommandTree` in, one plain sentence, the rows of each
 * kind of command and the closed-line summary out. Programs are the call meter's closed words (`nix`, `bash`, `bun` ...), never a
 * name or a command line. Every CPU and memory number means "at least"; a number that was not measured is "–", never 0.
 */
import type { CallWord } from '@ferretry/plugin-terminals/contract';
import type { CommandGroup, CommandTree, TreeGroup, TreeNode } from '../../../contract/index.ts';
import { bytesText, callTime } from './calls-model.ts';

export type TreeOrder = 'time' | 'cpu';

/** How a kind reads in "nix and direnv alone took at least 12 min of the 48 min spent on type checks." */
const SPENT_ON: Readonly<Record<CommandGroup, string>> = {
  test: 'tests',
  typecheck: 'type checks',
  lint: 'lint and format runs',
  build: 'builds',
  install: 'installs',
  git: 'git commands',
  search: 'searches',
  read: 'file reads',
  ci: 'waiting for CI',
  sleep: 'sleeps',
  ferret: 'waiting for other ferrets',
  'other-command': 'other commands',
  tool: 'other tools',
  mcp: 'MCP tools',
};

/** The words a person reads for the meter's words that are not a program's own name. */
const WORD_LABEL: Partial<Record<CallWord, string>> = {
  other: 'other programs',
  short: 'programs too quick to see',
};
export const wordLabel = (word: CallWord): string => WORD_LABEL[word] ?? word;

const joinNames = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/**
 * The one plain sentence on top, about the kind that took most time: the programs that spent the most time with nothing running under
 * them, and how much of the kind's time that was ("nix and direnv alone took at least 12 min of the 48 min spent on type checks.").
 * No measured run: undefined.
 */
export function treeSentence(tree: CommandTree): string | undefined {
  const group = tree.groups[0];
  if (group === undefined) return undefined;
  const own = new Map<CallWord, number>();
  for (const node of group.nodes) {
    const word = node.words.at(-1) as CallWord;
    own.set(word, (own.get(word) ?? 0) + node.selfMs);
  }
  const ranked = [...own].filter(([, ms]) => ms > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const total = ranked.reduce((sum, [, ms]) => sum + ms, 0);
  const named: [CallWord, number][] = [];
  for (const entry of ranked) {
    if (named.length >= 2 || named.reduce((sum, [, ms]) => sum + ms, 0) * 2 >= total) break;
    named.push(entry);
  }
  const elsewhere = group.away > 0 ? ' What ran on another computer is not measured.' : '';
  const kind = SPENT_ON[group.group];
  if (named.length === 0) return `${callTime(group.wallMs)} went to ${kind}.${elsewhere}`;
  const took = named.reduce((sum, [, ms]) => sum + ms, 0);
  const names = joinNames(named.map(([word]) => wordLabel(word)));
  return `${names} alone took at least ${callTime(took)} of the ${callTime(group.wallMs)} spent on ${kind}.${elsewhere}`;
}

/** The closed fold's one line: the sentence, or what is true when there is nothing to say yet. */
export function treeSummary(tree: CommandTree, meterOn: boolean): string {
  if (!meterOn) return 'Not measured here: the call meter is not running.';
  return treeSentence(tree) ?? (tree.unmeasured > 0 ? 'No command was measured yet.' : 'No commands yet.');
}

export interface TreeRow {
  /** The stack as one string: what a row is remembered by while it is open. */
  readonly id: string;
  readonly depth: number;
  readonly label: string;
  /** Something is under it that can be shown. */
  readonly openable: boolean;
  readonly open: boolean;
  /** Text for each column: `–` where it was not measured. */
  readonly time: string;
  readonly own: string;
  readonly cpu: string;
  readonly memory: string;
  readonly runs: string;
  /** 0 to 1: its share of the kind's time or CPU (the column it is sorted by). */
  readonly share: number;
  readonly sharePct: string;
}

interface Built {
  readonly words: readonly CallWord[];
  readonly cpuMs: number;
  readonly seenMs: number;
  readonly selfMs: number;
  readonly peak: number | null;
  readonly runs: number;
  readonly kids: Built[];
}

const larger = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b);

/**
 * The stacks of a kind as a tree. A stack with its own numbers keeps them; a parent no stack names (the meter's cap folded it) is made
 * from what is under it. CPU adds up what is under it (what a program ran, itself and what it started); time and memory are the
 * longest and largest, since what it started ran while it waited.
 */
export function buildTree(nodes: readonly TreeNode[]): Built[] {
  const made = new Map<string, { node: TreeNode | undefined; words: readonly CallWord[]; kids: string[] }>();
  const top: string[] = [];
  const ensure = (words: readonly CallWord[]): string => {
    const key = words.join('>');
    if (!made.has(key)) {
      made.set(key, { node: undefined, words, kids: [] });
      if (words.length === 1) top.push(key);
      else (made.get(ensure(words.slice(0, -1))) as { kids: string[] }).kids.push(key);
    }
    return key;
  };
  for (const node of nodes) {
    const key = ensure(node.words);
    (made.get(key) as { node: TreeNode | undefined }).node = node;
  }
  const build = (key: string): Built => {
    const found = made.get(key) as { node: TreeNode | undefined; words: readonly CallWord[]; kids: string[] };
    const kids = found.kids.map(build);
    const own = found.node;
    const under = kids.reduce((sum, kid) => sum + kid.cpuMs, 0);
    return {
      words: found.words,
      cpuMs: (own?.cpuMs ?? 0) + under,
      seenMs: Math.max(own?.seenMs ?? 0, ...kids.map(kid => kid.seenMs)),
      selfMs: own?.selfMs ?? 0,
      peak: kids.reduce((peak, kid) => larger(peak, kid.peak), own?.peakBytes ?? null),
      runs: Math.max(own?.runs ?? 0, ...kids.map(kid => kid.runs)),
      kids,
    };
  };
  return top.map(build);
}

const pct = (share: number): string => (share > 0 && share < 0.01 ? 'under 1%' : `${String(Math.round(share * 100))}%`);

/** The rows of one kind in order, biggest first by `order`, showing a row's children only when its id is in `open`. */
export function treeRows(group: TreeGroup, order: TreeOrder, open: ReadonlySet<string>): TreeRow[] {
  const total = order === 'time' ? group.wallMs : group.cpuMs;
  const key = (item: Built): number => (order === 'time' ? item.seenMs : item.cpuMs);
  const rows: TreeRow[] = [];
  const walk = (items: readonly Built[], depth: number): void => {
    const sorted = [...items].sort((a, b) => key(b) - key(a) || a.words.join('>').localeCompare(b.words.join('>')));
    for (const item of sorted) {
      const id = item.words.join('>');
      const share = total === 0 ? 0 : Math.min(1, key(item) / total);
      const isOpen = open.has(id) && item.kids.length > 0;
      rows.push({
        id,
        depth,
        label: wordLabel(item.words.at(-1) as CallWord),
        openable: item.kids.length > 0,
        open: isOpen,
        time: callTime(item.seenMs),
        own: callTime(item.selfMs),
        cpu: callTime(item.cpuMs),
        memory: item.peak === null ? '–' : bytesText(item.peak),
        runs: String(item.runs),
        share,
        sharePct: pct(share),
      });
      if (isOpen) walk(item.kids, depth + 1);
    }
  };
  walk(buildTree(group.nodes), 0);
  return rows;
}

/** The CPU of a kind that no stack holds: the meter saw the command use it but could not say which program did. */
export function notTold(group: TreeGroup): number {
  return Math.max(0, group.cpuMs - buildTree(group.nodes).reduce((sum, item) => sum + item.cpuMs, 0));
}

/** The line over one kind: how many runs, how long, how much CPU (at least). */
export function groupLine(group: TreeGroup): string {
  const runs = group.runs === 1 ? '1 run' : `${String(group.runs)} runs`;
  return `${runs} · ${callTime(group.wallMs)} · CPU at least ${callTime(group.cpuMs)}`;
}

/** What is not in the numbers of a kind: work that ran on another computer. Undefined when nothing did. */
export function awayNote(group: TreeGroup): string | undefined {
  if (group.away === 0) return undefined;
  const of = group.away === group.runs ? 'All' : `${String(group.away)} of the ${String(group.runs)}`;
  return `${of} ran nix, docker, ssh or aws: what they did on another computer is built elsewhere, not measured.`;
}

/** One line under the tree about the runs it could not cover; undefined when it covers all. */
export function treeFootnote(tree: CommandTree): string | undefined {
  const parts = [
    tree.unmeasured > 0
      ? `${String(tree.unmeasured)} long shell runs have no tree (too short, shared or not measured)`
      : '',
    tree.leftOut > 0 ? `${String(tree.leftOut)} shorter shell runs are not in it` : '',
  ].filter(part => part !== '');
  return parts.length === 0 ? undefined : `${parts.join('; ')}.`;
}
