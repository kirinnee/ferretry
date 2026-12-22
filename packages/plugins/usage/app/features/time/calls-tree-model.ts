/**
 * WHAT THE COMMAND TREE SAYS, as words and numbers. Pure and total: one `CommandTree` and a filter in, one plain sentence and the rows of
 * the table out. Programs are the call meter's closed words (`nix`, `bash`, `bun` ...), never a name or a command line.
 *
 * What the numbers mean (said once on the page, not in every head): time is the longest a program was seen alive (it includes the
 * time it waited for what it started), "on its own" is about the part with nothing running under it, processor is at least what it
 * used, memory is the largest single process (never a sum: forked children share pages). A number that was not measured is "–", never 0.
 * The processor time of a kind is its programs plus "Not told apart": the table never shows more than the command used.
 */
import type { CallWord } from '@ferretry/plugin-terminals/contract';
import type { CommandGroup, CommandTree, TreeGroup, TreeNode } from '../../../contract/index.ts';
import { bytesText, callTime } from './calls-model.ts';

export type TreeOrder = 'time' | 'cpu';
export type TreeView = 'kind' | 'program';

/** What is shown: the kinds of work ticked (none ticked is all of them) and a part of a program's name. */
export interface TreeFilter {
  readonly kinds: ReadonlySet<CommandGroup>;
  readonly program: string;
}
export const NO_FILTER: TreeFilter = { kinds: new Set(), program: '' };
const needle = (filter: TreeFilter): string => filter.program.trim().toLowerCase();
export const isFiltered = (filter: TreeFilter): boolean => filter.kinds.size > 0 || needle(filter) !== '';

/** How a kind reads at the head of the sentence and of its row. */
const KIND_NAME: Readonly<Record<CommandGroup, string>> = {
  test: 'Tests',
  typecheck: 'Type checks',
  lint: 'Lint and format runs',
  build: 'Builds',
  install: 'Installs',
  git: 'Git commands',
  search: 'Searches',
  read: 'File reads',
  ci: 'Waiting for CI',
  sleep: 'Sleeps',
  ferret: 'Waiting for other ferrets',
  'other-command': 'Other commands',
  tool: 'Other tools',
  mcp: 'MCP tools',
};
export const kindName = (group: CommandGroup): string => KIND_NAME[group];
const lower = (text: string): string => `${text.slice(0, 1).toLowerCase()}${text.slice(1)}`;

/** The words a person reads for the meter's words that are not a program's own name. */
const WORD_LABEL: Partial<Record<CallWord, string>> = {
  other: 'Other programs',
  short: 'Programs too quick to see, and the last seconds of ended ones',
};
export const wordLabel = (word: CallWord): string => WORD_LABEL[word] ?? word;
const REST: ReadonlySet<CallWord> = new Set<CallWord>(['other', 'short']);

const joinNames = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const larger = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b);
const lastWord = (node: TreeNode): CallWord => node.words.at(-1) as CallWord;
const stackId = (node: TreeNode): string => node.words.join('>');

/** The CPU of a kind that no stack holds: the meter saw the command use it but could not say which program did. */
export const notTold = (group: TreeGroup): number =>
  Math.max(0, group.cpuMs - sum(group.nodes.map(node => node.cpuMs)));

/**
 * The tree under a filter. A kind not ticked goes. With a program typed, a stack stays when its own program matches (the word or what
 * a person reads for it) and so do the stacks above it (its place stays clear); a kind with no such stack goes, and its processor
 * time is then what the kept stacks hold, so "Not told apart" is nothing and the totals follow the filter. The kind's time stays the
 * time of its runs.
 */
export function filterTree(tree: CommandTree, filter: TreeFilter): CommandTree {
  const text = needle(filter);
  const groups = tree.groups
    .filter(group => filter.kinds.size === 0 || filter.kinds.has(group.group))
    .flatMap((group): TreeGroup[] => {
      if (text === '') return [group];
      const hit = (node: TreeNode): boolean =>
        lastWord(node).includes(text) || wordLabel(lastWord(node)).toLowerCase().includes(text);
      const hits = group.nodes.filter(hit);
      const keep = group.nodes.filter(
        node =>
          hit(node) ||
          hits.some(found => found.words.length > node.words.length && stackId(found).startsWith(`${stackId(node)}>`)),
      );
      if (hits.length === 0) return [];
      return [{ ...group, nodes: keep, cpuMs: sum(keep.map(node => node.cpuMs)) }];
    });
  return { ...tree, groups };
}

/** What ran outside the ferret, in the one wording the page uses (the line over the table and the mark on a kind). */
export const awayText = (away: number, runs: number): string =>
  `In ${String(away)} of ${String(runs)} runs nix, docker, ssh or aws did work outside the ferret. That work is not measured here.`;

/** The line over the table about outside work in the runs shown; undefined when none ran such a program. */
export function awayLine(tree: CommandTree): string | undefined {
  const away = sum(tree.groups.map(group => group.away));
  return away === 0 ? undefined : awayText(away, sum(tree.groups.map(group => group.runs)));
}

/**
 * The one plain sentence on top ("Type checks took 48 min. nix and direnv themselves: about 12 min of it."): about the kind that took
 * most time, or about the kinds in the filter. The programs named are those that spent the most time with nothing running under them.
 * No measured run: undefined.
 */
export function treeSentence(tree: CommandTree, filter: TreeFilter = NO_FILTER): string | undefined {
  const groups = isFiltered(filter) ? tree.groups : tree.groups.slice(0, 1);
  if (groups.length === 0) return undefined;
  const names = groups.map((group, at) => (at === 0 ? kindName(group.group) : lower(kindName(group.group))));
  const head = `${joinNames(names)} took ${callTime(sum(groups.map(group => group.wallMs)))}.`;
  const own = new Map<CallWord, number>();
  for (const group of groups)
    for (const node of group.nodes) own.set(lastWord(node), (own.get(lastWord(node)) ?? 0) + node.selfMs);
  const ranked = [...own]
    .filter(([word, ms]) => ms > 0 && !REST.has(word))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const total = sum(ranked.map(([, ms]) => ms));
  const named: [CallWord, number][] = [];
  for (const entry of ranked) {
    if (named.length >= 2 || sum(named.map(([, ms]) => ms)) * 2 >= total) break;
    named.push(entry);
  }
  if (named.length === 0) return head;
  const who = joinNames(named.map(([word]) => word));
  return `${head} ${who} ${named.length === 1 ? 'itself' : 'themselves'}: about ${callTime(sum(named.map(([, ms]) => ms)))} of it.`;
}

/** The closed fold's one line: the sentence, or what is true when there is nothing to say yet. */
export function treeSummary(tree: CommandTree, meterOn: boolean): string {
  if (!meterOn) return 'Not measured here: the call meter is not running.';
  return treeSentence(tree) ?? 'Measured from now on.';
}

/** What a person reads when nothing was measured: it starts now, and what could not be measured is said. */
export const EMPTY_TEXT = 'Measured from now on. Commands show up here as the ferret works.';

/** The one line that tells what the bars and numbers are (the heads carry no "at least" or "about"). */
export function legendLine(order: TreeOrder, view: TreeView): string {
  if (view === 'program')
    return order === 'time'
      ? 'Bar: about the time a program had nothing running under it, over all kinds of work. Processor is at least; memory is the largest single process.'
      : 'Bar: processor time, at least, over all kinds of work. Memory is the largest single process, never a sum.';
  return order === 'time'
    ? 'Solid bar: about the time a program had nothing running under it. Striped bar: the time in what it started. Processor is at least; memory is the largest single process.'
    : 'Bar: processor time, at least. Memory is the largest single process, never a sum.';
}

/** What the filter shows, in words ("Showing tests and type checks, programs named “nix”."); undefined when nothing is filtered. */
export function filterLine(filter: TreeFilter): string | undefined {
  if (!isFiltered(filter)) return undefined;
  const kinds = [...filter.kinds].map(kindName).map(lower);
  const parts = [
    filter.kinds.size > 0 ? joinNames(kinds) : 'all kinds of work',
    needle(filter) === '' ? '' : `programs named “${filter.program.trim()}”`,
  ].filter(text => text !== '');
  return `Showing ${parts.join(', ')}. The sentence and the shares follow it.`;
}

export type RowKind = 'group' | 'node' | 'more' | 'not-told' | 'program' | 'in-kind';

export interface TreeRow {
  /** What a row is remembered by while it is open (unique in its table). */
  readonly id: string;
  readonly kind: RowKind;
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
  /** 0 to 1 of the table's scale: the dark part of the bar (its own time, or the processor time when sorted by it) and the light part (the time in what it started). */
  readonly ownFrac: number;
  readonly waitFrac: number;
  /** Its share of the table's total in the column it is sorted by. */
  readonly sharePct: string;
  /** The mark on a kind that ran something outside the ferret: the same words as the line over the table. */
  readonly away?: string;
}

const pct = (share: number): string => (share > 0 && share < 0.01 ? 'under 1%' : `${String(Math.round(share * 100))}%`);
const part = (value: number, scale: number): number => (scale <= 0 ? 0 : Math.max(0, Math.min(1, value / scale)));
const memoryText = (peak: number | null): string => (peak === null ? '–' : bytesText(peak));

interface Built {
  readonly words: readonly CallWord[];
  readonly cpuMs: number;
  readonly seenMs: number;
  readonly selfMs: number;
  readonly peak: number | null;
  readonly runs: number;
  readonly kids: Built[];
}

/**
 * The stacks of a kind as a tree. A stack with its own numbers keeps them; a parent no stack names (the meter's cap folded it) is made
 * from what is under it. Processor time adds up what is under it (what a program ran, itself and what it started); time and memory are the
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
    return {
      words: found.words,
      cpuMs: (own?.cpuMs ?? 0) + sum(kids.map(kid => kid.cpuMs)),
      seenMs: Math.max(own?.seenMs ?? 0, ...kids.map(kid => kid.seenMs)),
      selfMs: own?.selfMs ?? 0,
      peak: kids.reduce((peak, kid) => larger(peak, kid.peak), own?.peakBytes ?? null),
      runs: Math.max(own?.runs ?? 0, ...kids.map(kid => kid.runs)),
      kids,
    };
  };
  return top.map(build);
}

/** The id of a kind's row, and the ids of the rows under it (also what the page opens first). */
export const groupId = (group: CommandGroup): string => `kind:${group}`;
/** What is open when the page first draws: the biggest kind, one level. Everything else is closed. */
export const firstOpen = (tree: CommandTree): ReadonlySet<string> =>
  new Set(tree.groups[0] === undefined ? [] : [groupId(tree.groups[0].group)]);

/**
 * The one table of kinds: a row per kind (biggest first by the order), under it the programs and then what they started. A row's
 * children show only when its id is in `open`. Rows under 1% of their level are folded into "N more, under 1%", which opens; the
 * meter's own words `short` and `other` are never folded.
 */
export function treeTable(tree: CommandTree, order: TreeOrder, open: ReadonlySet<string>, openAll = false): TreeRow[] {
  const by = (time: number, cpu: number): number => (order === 'time' ? time : cpu);
  const scale = Math.max(...tree.groups.map(group => by(group.wallMs, group.cpuMs)), 0);
  const total = sum(tree.groups.map(group => by(group.wallMs, group.cpuMs)));
  const bar = (own: number, seen: number, cpu: number): Pick<TreeRow, 'ownFrac' | 'waitFrac'> =>
    order === 'time'
      ? { ownFrac: part(own, scale), waitFrac: part(Math.max(0, seen - own), Math.max(scale, 1)) }
      : { ownFrac: part(cpu, scale), waitFrac: 0 };
  const groups = [...tree.groups].sort(
    (a, b) => by(b.wallMs, b.cpuMs) - by(a.wallMs, a.cpuMs) || a.group.localeCompare(b.group),
  );
  const rows: TreeRow[] = [];
  for (const group of groups) {
    const built = buildTree(group.nodes);
    const own = Math.min(group.wallMs, sum(group.nodes.map(node => node.selfMs)));
    const id = groupId(group.group);
    const told = notTold(group);
    const isOpen = openAll || open.has(id);
    const kindTotal = by(group.wallMs, group.cpuMs);
    const share = (value: number, of: number): string => pct(of <= 0 ? 0 : Math.min(1, value / of));
    rows.push({
      id,
      kind: 'group',
      depth: 0,
      label: kindName(group.group),
      openable: built.length > 0 || told > 0,
      open: isOpen,
      time: callTime(group.wallMs),
      own: callTime(own),
      cpu: callTime(group.cpuMs),
      memory: memoryText(group.nodes.reduce<number | null>((peak, node) => larger(peak, node.peakBytes), null)),
      runs: String(group.runs),
      ...bar(own, group.wallMs, group.cpuMs),
      sharePct: share(kindTotal, total),
      ...(group.away > 0 ? { away: awayText(group.away, group.runs) } : {}),
    });
    if (!isOpen) continue;
    const key = (item: Built): number => by(item.seenMs, item.cpuMs);
    const walk = (items: readonly Built[], depth: number, parent: string): void => {
      const sorted = [...items].sort((a, b) => key(b) - key(a) || a.words.join('>').localeCompare(b.words.join('>')));
      const small = (item: Built): boolean => !REST.has(item.words.at(-1) as CallWord) && key(item) < kindTotal / 100;
      const folded = sorted.filter(small);
      const shown = folded.length >= 2 ? sorted.filter(item => !small(item)) : sorted;
      const emit = (item: Built): void => {
        const rowId = `${group.group}|${item.words.join('>')}`;
        const isItemOpen = openAll || open.has(rowId);
        rows.push({
          id: rowId,
          kind: 'node',
          depth,
          label: wordLabel(item.words.at(-1) as CallWord),
          openable: item.kids.length > 0,
          open: isItemOpen,
          time: callTime(item.seenMs),
          own: callTime(item.selfMs),
          cpu: callTime(item.cpuMs),
          memory: memoryText(item.peak),
          runs: String(item.runs),
          ...bar(item.selfMs, item.seenMs, item.cpuMs),
          sharePct: share(key(item), kindTotal),
        });
        if (isItemOpen && item.kids.length > 0) walk(item.kids, depth + 1, rowId);
      };
      for (const item of shown) emit(item);
      if (folded.length < 2) return;
      const moreId = `${parent}#more`;
      const isMoreOpen = openAll || open.has(moreId);
      rows.push({
        id: moreId,
        kind: 'more',
        depth,
        label: `${String(folded.length)} more, under 1%`,
        openable: true,
        open: isMoreOpen,
        time: callTime(Math.max(...folded.map(item => item.seenMs))),
        own: callTime(sum(folded.map(item => item.selfMs))),
        cpu: callTime(sum(folded.map(item => item.cpuMs))),
        memory: memoryText(folded.reduce<number | null>((peak, item) => larger(peak, item.peak), null)),
        runs: String(Math.max(...folded.map(item => item.runs))),
        ...bar(
          sum(folded.map(item => item.selfMs)),
          Math.max(...folded.map(item => item.seenMs)),
          sum(folded.map(item => item.cpuMs)),
        ),
        sharePct: share(sum(folded.map(key)), kindTotal),
      });
      if (isMoreOpen) for (const item of folded) emit(item);
    };
    walk(built, 1, id);
    if (told > 0)
      rows.push({
        id: `${group.group}|#told`,
        kind: 'not-told',
        depth: 1,
        label: 'Not told apart',
        openable: false,
        open: false,
        time: '–',
        own: '–',
        cpu: callTime(told),
        memory: '–',
        runs: '–',
        ...bar(0, 0, told),
        sharePct: order === 'cpu' ? share(told, kindTotal) : '–',
      });
  }
  return rows;
}

/**
 * The second view: ONE row per program over all kinds (what it did on its own, processor, the largest memory, runs) and, open, under
 * which kinds. Time is never added up here: a parent and its child are alive for the same minutes, so a program's time is its own time.
 */
export function programTable(
  tree: CommandTree,
  order: TreeOrder,
  open: ReadonlySet<string>,
  openAll = false,
): TreeRow[] {
  interface Acc {
    own: number;
    cpu: number;
    peak: number | null;
    runs: number;
    kinds: Map<CommandGroup, { own: number; cpu: number; peak: number | null; runs: number }>;
  }
  const words = new Map<CallWord, Acc>();
  for (const group of tree.groups)
    for (const node of group.nodes) {
      const word = lastWord(node);
      const acc = words.get(word) ?? { own: 0, cpu: 0, peak: null, runs: 0, kinds: new Map() };
      acc.own += node.selfMs;
      acc.cpu += node.cpuMs;
      acc.peak = larger(acc.peak, node.peakBytes);
      acc.runs = Math.max(acc.runs, node.runs);
      const kind = acc.kinds.get(group.group) ?? { own: 0, cpu: 0, peak: null, runs: 0 };
      kind.own += node.selfMs;
      kind.cpu += node.cpuMs;
      kind.peak = larger(kind.peak, node.peakBytes);
      kind.runs = Math.max(kind.runs, node.runs);
      acc.kinds.set(group.group, kind);
      words.set(word, acc);
    }
  const key = (item: { own: number; cpu: number }): number => (order === 'time' ? item.own : item.cpu);
  const ranked = [...words].sort((a, b) => key(b[1]) - key(a[1]) || a[0].localeCompare(b[0]));
  const scale = Math.max(...ranked.map(([, acc]) => key(acc)), 0);
  const total = sum(ranked.map(([, acc]) => key(acc)));
  const bar = (item: { own: number; cpu: number }): Pick<TreeRow, 'ownFrac' | 'waitFrac'> => ({
    ownFrac: part(key(item), scale),
    waitFrac: 0,
  });
  const rows: TreeRow[] = [];
  for (const [word, acc] of ranked) {
    const id = `word:${word}`;
    const isOpen = openAll || open.has(id);
    rows.push({
      id,
      kind: 'program',
      depth: 0,
      label: wordLabel(word),
      openable: acc.kinds.size > 0,
      open: isOpen,
      time: '–',
      own: callTime(acc.own),
      cpu: callTime(acc.cpu),
      memory: memoryText(acc.peak),
      runs: String(acc.runs),
      ...bar(acc),
      sharePct: pct(total <= 0 ? 0 : Math.min(1, key(acc) / total)),
    });
    if (!isOpen) continue;
    const kinds = [...acc.kinds].sort((a, b) => key(b[1]) - key(a[1]) || a[0].localeCompare(b[0]));
    for (const [group, kind] of kinds)
      rows.push({
        id: `${id}|${group}`,
        kind: 'in-kind',
        depth: 1,
        label: kindName(group),
        openable: false,
        open: false,
        time: '–',
        own: callTime(kind.own),
        cpu: callTime(kind.cpu),
        memory: memoryText(kind.peak),
        runs: String(kind.runs),
        ...bar(kind),
        sharePct: pct(key(acc) <= 0 ? 0 : Math.min(1, key(kind) / key(acc))),
      });
  }
  const told = sum(tree.groups.map(notTold));
  if (told > 0)
    rows.push({
      id: 'word:#told',
      kind: 'not-told',
      depth: 0,
      label: 'Not told apart',
      openable: false,
      open: false,
      time: '–',
      own: '–',
      cpu: callTime(told),
      memory: '–',
      runs: '–',
      ownFrac: 0,
      waitFrac: 0,
      sharePct: '–',
    });
  return rows;
}

/** One line under the table about the runs it could not cover; undefined when it covers all. */
export function treeFootnote(tree: CommandTree): string | undefined {
  const parts = [
    tree.unmeasured > 0
      ? `${String(tree.unmeasured)} long shell runs have no tree (too short, shared or not measured)`
      : '',
    tree.leftOut > 0 ? `${String(tree.leftOut)} shorter shell runs are not in it` : '',
  ].filter(part => part !== '');
  return parts.length === 0 ? undefined : `${parts.join('; ')}.`;
}
