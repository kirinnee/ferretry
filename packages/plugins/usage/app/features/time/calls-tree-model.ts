/**
 * WHAT THE COMMAND TREE SAYS, as words and numbers. Pure and total: one `CommandTree` and a filter in, one plain sentence and the rows of
 * the table out. Programs are the call meter's closed words (`nix`, `bash`, `bun` ...), never a name or a command line.
 *
 * What the numbers mean (said once on the page, not in every head): TIME is the longest a program was seen alive (it includes the time it
 * waited for what it started); ITSELF is about the part with nothing running under it; PROCESSOR and MEMORY are of the program itself,
 * never of what it started (processor is at least; memory is the largest single process, never a sum). A kind's row carries the kind's
 * totals, so the processor times of the programs under a kind plus "Not told apart" add up to the kind's row, and a reader can check it.
 * A number that was not measured is "–", never 0. Runs add up over kinds (kinds never share a run); inside one kind the largest is kept.
 */
import type { CallWord } from '@ferretry/plugin-terminals/contract';
import type { CommandGroup, CommandTree, TreeGroup, TreeNode } from '../../../contract/index.ts';
import { bytesText, callTime } from './calls-model.ts';

export type TreeOrder = 'time' | 'cpu';
export type TreeView = 'kind' | 'program';

/** What is shown: the kinds of work ticked (none ticked means all of them: see {@link toggleKind}) and a part of a program's name. */
export interface TreeFilter {
  readonly kinds: ReadonlySet<CommandGroup>;
  readonly program: string;
}
export const NO_FILTER: TreeFilter = { kinds: new Set(), program: '' };
const needle = (filter: TreeFilter): string => filter.program.trim().toLowerCase();
export const isFiltered = (filter: TreeFilter): boolean => filter.kinds.size > 0 || needle(filter) !== '';

/** Whether a kind is on in the filter: every kind is on until some are switched off. */
export const kindIsOn = (filter: TreeFilter, kind: CommandGroup): boolean =>
  filter.kinds.size === 0 || filter.kinds.has(kind);

/**
 * A tap on a kind's tick. All kinds start on; switching one off leaves the others on; switching them all on again is "no filter on
 * kinds"; the last kind on cannot be switched off (a page with nothing on says nothing).
 */
export function toggleKind(filter: TreeFilter, kind: CommandGroup, all: readonly CommandGroup[]): TreeFilter {
  const on = new Set(filter.kinds.size === 0 ? all : filter.kinds);
  if (on.has(kind)) {
    if (on.size > 1) on.delete(kind);
  } else on.add(kind);
  return { ...filter, kinds: on.size >= all.length ? new Set() : on };
}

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

/** The processor time of a kind that no stack holds: the meter saw the command use it but could not say which program did. */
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
    .filter(group => kindIsOn(filter, group.group))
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

/** The quiet grey line about work that can happen outside the ferret (never an alarm on a row): in how many of the runs shown a program that may have done it ran. */
export const awayText = (away: number, runs: number): string =>
  `nix, docker, ssh and aws can have work done outside the ferret (${String(away)} of ${String(runs)} runs used one of them). That part is not measured.`;

/** The line over the table about outside work in the runs shown; undefined when no run used such a program. */
export function awayLine(tree: CommandTree): string | undefined {
  const away = sum(tree.groups.map(group => group.away));
  return away === 0 ? undefined : awayText(away, sum(tree.groups.map(group => group.runs)));
}

/**
 * The one plain sentence on top ("Type checks took 48 min: bun itself about 31 min, nix 8 min, direnv 4 min."): about the kind that took
 * most time, or about the kinds in the filter. Up to three programs, the ones that spent the most time with nothing running under them,
 * biggest first. No measured run: undefined.
 */
export function treeSentence(tree: CommandTree, filter: TreeFilter = NO_FILTER): string | undefined {
  const groups = isFiltered(filter) ? tree.groups : tree.groups.slice(0, 1);
  if (groups.length === 0) return undefined;
  const names = groups.map((group, at) => (at === 0 ? kindName(group.group) : lower(kindName(group.group))));
  const head = `${joinNames(names)} took ${callTime(sum(groups.map(group => group.wallMs)))}`;
  const own = new Map<CallWord, number>();
  for (const group of groups)
    for (const node of group.nodes) own.set(lastWord(node), (own.get(lastWord(node)) ?? 0) + node.selfMs);
  const named = [...own]
    .filter(([word, ms]) => ms > 0 && !REST.has(word))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3);
  if (named.length === 0) return `${head}.`;
  const parts = named.map(([word, ms], at) => `${word}${at === 0 ? ' itself about' : ''} ${callTime(ms)}`);
  return `${head}: ${parts.join(', ')}.`;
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
      ? 'Bar: about the time a program had nothing running under it, over all kinds of work. Processor and memory are of the program itself: processor is at least, memory is the largest single process.'
      : 'Bar: processor time of the program itself, at least, over all kinds of work. Memory is the largest single process, never a sum.';
  return order === 'time'
    ? 'Solid bar: about the time a program had nothing running under it. Striped bar: the time in what it started. Processor and memory are of the program itself: processor is at least, memory is the largest single process.'
    : 'Solid bar: processor time of the program itself, at least. Striped bar: that of what it started. Memory is the largest single process, never a sum.';
}

/** The words on the Filter button: what is on, or just "Filter". */
export function filterSummary(filter: TreeFilter): string {
  if (!isFiltered(filter)) return 'Filter';
  const parts = [
    filter.kinds.size > 0 ? [...filter.kinds].map(kindName).map(lower).join(', ') : '',
    needle(filter) === '' ? '' : filter.program.trim(),
  ].filter(text => text !== '');
  return `Filter: ${parts.join(' · ')}`;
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
  /** Text for each column: `–` where it was not measured; `null` where the row has no such column (a kind has no "itself"). */
  readonly time: string;
  readonly own: string | null;
  readonly cpu: string;
  readonly memory: string;
  readonly runs: string;
  /** The processor time of this row in ms (the program itself; a kind's row: the kind's total). */
  readonly cpuMs: number;
  /** 0 to 1 of the table's base: the solid part of the bar and the striped part (what the program started). Bar length and percent go together. */
  readonly ownFrac: number;
  readonly waitFrac: number;
  /** Its share of the base (all the command time on the page, or all its processor time) in the column it is sorted by. */
  readonly sharePct: string;
}

const pct = (share: number): string => (share > 0 && share < 0.01 ? 'under 1%' : `${String(Math.round(share * 100))}%`);
const part = (value: number, base: number): number => (base <= 0 ? 0 : Math.max(0, Math.min(1, value / base)));
const memoryText = (peak: number | null): string => (peak === null ? '–' : bytesText(peak));

interface Built {
  readonly words: readonly CallWord[];
  /** What the program itself used (its own stack), and what everything under it used. */
  readonly cpuMs: number;
  readonly underCpuMs: number;
  readonly seenMs: number;
  readonly selfMs: number;
  /** The program's own largest process. */
  readonly peak: number | null;
  readonly runs: number;
  readonly kids: Built[];
}

/**
 * The stacks of a kind as a tree. A stack with its own numbers keeps them; a parent no stack names (the meter's cap folded it) has none
 * of its own and takes only time and runs from what is under it. Time and runs are the longest and largest, since what it started ran
 * while it waited; processor and memory stay of the program itself, with the processor time of what is under it kept apart.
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
      cpuMs: own?.cpuMs ?? 0,
      underCpuMs: sum(kids.map(kid => kid.cpuMs + kid.underCpuMs)),
      seenMs: Math.max(own?.seenMs ?? 0, ...kids.map(kid => kid.seenMs)),
      selfMs: own?.selfMs ?? 0,
      peak: own?.peakBytes ?? null,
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
 * meter's own words `short` and `other` are never folded. Every percent and every bar is of ONE base: all the command time on the page
 * (or all its processor time), so a child is never above its parent.
 */
export function treeTable(tree: CommandTree, order: TreeOrder, open: ReadonlySet<string>, openAll = false): TreeRow[] {
  const by = (time: number, cpu: number): number => (order === 'time' ? time : cpu);
  const base = sum(tree.groups.map(group => by(group.wallMs, group.cpuMs)));
  const share = (value: number): string => pct(base <= 0 ? 0 : Math.min(1, value / base));
  const bar = (selfPart: number, startedPart: number): Pick<TreeRow, 'ownFrac' | 'waitFrac'> => {
    const ownFrac = part(selfPart, base);
    return { ownFrac, waitFrac: Math.min(1 - ownFrac, part(startedPart, base)) };
  };
  const groups = [...tree.groups].sort(
    (a, b) => by(b.wallMs, b.cpuMs) - by(a.wallMs, a.cpuMs) || a.group.localeCompare(b.group),
  );
  const rows: TreeRow[] = [];
  for (const group of groups) {
    const built = buildTree(group.nodes);
    const id = groupId(group.group);
    const told = notTold(group);
    const isOpen = openAll || open.has(id);
    const kindValue = by(group.wallMs, group.cpuMs);
    rows.push({
      id,
      kind: 'group',
      depth: 0,
      label: kindName(group.group),
      openable: built.length > 0 || told > 0,
      open: isOpen,
      time: callTime(group.wallMs),
      own: null,
      cpu: callTime(group.cpuMs),
      memory: memoryText(group.nodes.reduce<number | null>((peak, node) => larger(peak, node.peakBytes), null)),
      runs: String(group.runs),
      cpuMs: group.cpuMs,
      ...bar(kindValue, 0),
      sharePct: share(kindValue),
    });
    if (!isOpen) continue;
    const key = (item: Built): number => by(item.seenMs, item.cpuMs + item.underCpuMs);
    const walk = (items: readonly Built[], depth: number, parent: string): void => {
      const sorted = [...items].sort((a, b) => key(b) - key(a) || a.words.join('>').localeCompare(b.words.join('>')));
      const small = (item: Built): boolean => !REST.has(item.words.at(-1) as CallWord) && key(item) < kindValue / 100;
      const folded = sorted.filter(small);
      const shown = folded.length >= 2 ? sorted.filter(item => !small(item)) : sorted;
      const barOf = (selfMs: number, seenMs: number, cpu: number, under: number) =>
        order === 'time' ? bar(selfMs, Math.max(0, seenMs - selfMs)) : bar(cpu, under);
      const emit = (item: Built): void => {
        const rowId = `${group.group}|${item.words.join('>')}`;
        const isItemOpen = item.kids.length > 0 && (openAll || open.has(rowId));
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
          cpuMs: item.cpuMs,
          ...barOf(item.selfMs, item.seenMs, item.cpuMs, item.underCpuMs),
          sharePct: share(key(item)),
        });
        if (isItemOpen) walk(item.kids, depth + 1, rowId);
      };
      for (const item of shown) emit(item);
      if (folded.length < 2) return;
      const moreId = `${parent}#more`;
      const isMoreOpen = openAll || open.has(moreId);
      const total = { self: sum(folded.map(item => item.selfMs)), cpu: sum(folded.map(item => item.cpuMs)) };
      const seen = Math.max(...folded.map(item => item.seenMs));
      rows.push({
        id: moreId,
        kind: 'more',
        depth,
        label: `${String(folded.length)} more, under 1%`,
        openable: true,
        open: isMoreOpen,
        time: callTime(seen),
        own: callTime(total.self),
        cpu: callTime(total.cpu),
        memory: memoryText(folded.reduce<number | null>((peak, item) => larger(peak, item.peak), null)),
        runs: String(Math.max(...folded.map(item => item.runs))),
        cpuMs: total.cpu,
        ...barOf(total.self, seen, total.cpu, sum(folded.map(item => item.underCpuMs))),
        sharePct: share(sum(folded.map(key))),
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
        cpuMs: told,
        ...bar(order === 'cpu' ? told : 0, 0),
        sharePct: order === 'cpu' ? share(told) : '–',
      });
  }
  return rows;
}

/**
 * The second view: ONE row per program over all kinds (what it did on its own, processor and memory of the program itself, runs) and,
 * open, under which kinds. Time is never added up here: a parent and its child are alive for the same minutes, so a program's time is
 * its own time. Kinds never share a run, so a program's runs ADD UP over the kinds; inside one kind the largest is kept.
 */
export function programTable(
  tree: CommandTree,
  order: TreeOrder,
  open: ReadonlySet<string>,
  openAll = false,
): TreeRow[] {
  interface One {
    own: number;
    cpu: number;
    peak: number | null;
    runs: number;
  }
  interface Acc extends One {
    kinds: Map<CommandGroup, One>;
  }
  const words = new Map<CallWord, Acc>();
  for (const group of tree.groups)
    for (const node of group.nodes) {
      const word = lastWord(node);
      const acc = words.get(word) ?? { own: 0, cpu: 0, peak: null, runs: 0, kinds: new Map<CommandGroup, One>() };
      const kind = acc.kinds.get(group.group) ?? { own: 0, cpu: 0, peak: null, runs: 0 };
      kind.own += node.selfMs;
      kind.cpu += node.cpuMs;
      kind.peak = larger(kind.peak, node.peakBytes);
      kind.runs = Math.max(kind.runs, node.runs);
      acc.kinds.set(group.group, kind);
      words.set(word, acc);
    }
  for (const acc of words.values())
    for (const kind of acc.kinds.values()) {
      acc.own += kind.own;
      acc.cpu += kind.cpu;
      acc.peak = larger(acc.peak, kind.peak);
      acc.runs += kind.runs;
    }
  const key = (item: One): number => (order === 'time' ? item.own : item.cpu);
  const ranked = [...words].sort((a, b) => key(b[1]) - key(a[1]) || a[0].localeCompare(b[0]));
  const total = sum(ranked.map(([, acc]) => key(acc)));
  const bar = (item: One): Pick<TreeRow, 'ownFrac' | 'waitFrac'> => ({ ownFrac: part(key(item), total), waitFrac: 0 });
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
      cpuMs: acc.cpu,
      ...bar(acc),
      sharePct: pct(part(key(acc), total)),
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
        cpuMs: kind.cpu,
        ...bar(kind),
        sharePct: pct(part(key(kind), total)),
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
      cpuMs: told,
      ownFrac: 0,
      waitFrac: 0,
      sharePct: '–',
    });
  return rows;
}

/** The one quiet line under a row's bar on a phone (the other numbers of the row). A kind has no "itself". */
export function numbersLine(row: TreeRow): string {
  return [
    row.own === null ? '' : `itself ${row.own}`,
    `processor ${row.cpu}`,
    row.memory,
    row.runs === '1' ? '1 run' : `${row.runs} runs`,
  ]
    .filter(text => text !== '' && text !== '–' && !text.endsWith(' –') && text !== '– runs')
    .join(' · ');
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
