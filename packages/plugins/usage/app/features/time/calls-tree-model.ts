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
import type { CommandGroup, CommandTree, TimePackCalls, TreeGroup, TreeNode } from '../../../contract/index.ts';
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
  ci: 'Waits for CI',
  sleep: 'Sleeps',
  ferret: 'Waits for other ferrets',
  'other-command': 'Other commands',
  tool: 'Other tools',
  mcp: 'MCP tools',
};
export const kindName = (group: CommandGroup): string => KIND_NAME[group];
const lower = (text: string): string => `${text.slice(0, 1).toLowerCase()}${text.slice(1)}`;

/** The words a person reads for the meter's words that are not a program's own name. */
const WORD_LABEL: Partial<Record<string, string>> = {
  other: 'Other programs',
  short: 'Programs too quick to see, and the last seconds of ended ones',
};
export const wordLabel = (word: string): string => WORD_LABEL[word] ?? word;
/** The meter's own words: never folded into "N more", never named in the sentence (they are no program a person can act on). */
const REST: ReadonlySet<string> = new Set(['other', 'short']);
/** The one word with NO time of its own: "other" (programs the list does not name) is measured like any program. */
const NO_TIME = 'short';
const hasTime = (word: string): boolean => word !== NO_TIME;

const joinNames = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const larger = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b);
const lastOf = (words: readonly string[]): string => words.at(-1) ?? '';
const lastWord = (node: TreeNode): string => lastOf(node.words);
const stackId = (node: TreeNode): string => node.words.join('>');

/** The processor time of a kind that no stack holds: the meter saw the command use it but could not say which program did. */
export const notTold = (group: TreeGroup): number =>
  Math.max(0, group.cpuMs - sum(group.nodes.map(node => node.cpuMs)));

/**
 * The tree under the kinds that are on. The program typed does NOT change it: every kind keeps its totals and the one base of the
 * percents stays that of the ticked kinds, so a hit is read against the same whole (see {@link programMatch}).
 */
export const filterTree = (tree: CommandTree, filter: TreeFilter): CommandTree => ({
  ...tree,
  groups: tree.groups.filter(group => kindIsOn(filter, group.group)),
});

/** Whether a word matches the program typed (the word, or what a person reads for it); undefined when nothing is typed. */
export function programMatch(filter: TreeFilter): ((word: string) => boolean) | undefined {
  const text = needle(filter);
  return text === '' ? undefined : word => word.includes(text) || wordLabel(word).toLowerCase().includes(text);
}

/**
 * Whether the program typed is in the kinds shown: in some stack, and, by program, also in the time a program had alone (which is never
 * cut, so a program whose stack was folded into "other" still has its row there).
 */
export const hasMatch = (tree: CommandTree, filter: TreeFilter, view: TreeView = 'kind'): boolean => {
  const match = programMatch(filter);
  return (
    match === undefined ||
    tree.groups.some(
      group =>
        group.nodes.some(node => match(lastWord(node))) ||
        (view === 'program' && group.alone.some(each => match(each.word))),
    )
  );
};

/** The stacks a program typed leaves in a kind: the hits, what they started and the stacks above them, whole; none when there is no hit. */
function related(nodes: readonly TreeNode[], match: (word: string) => boolean): TreeNode[] {
  const hits = nodes.filter(node => match(lastWord(node)));
  if (hits.length === 0) return [];
  const under = (below: TreeNode, above: TreeNode): boolean =>
    below.words.length > above.words.length && stackId(below).startsWith(`${stackId(above)}>`);
  return nodes.filter(node => hits.some(found => found === node || under(found, node) || under(node, found)));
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
  const match = programMatch(filter);
  const withHit =
    match === undefined ? tree.groups : tree.groups.filter(group => related(group.nodes, match).length > 0);
  const groups = isFiltered(filter) ? withHit : withHit.slice(0, 1);
  if (groups.length === 0) return undefined;
  const count = sum(groups.map(group => group.runs));
  const partial = tree.unmeasured > 0 || tree.leftOut > 0 || tree.noEnd > 0;
  const kinds = joinNames(groups.map(group => lower(kindName(group.group))));
  const time = callTime(sum(groups.map(group => group.wallMs)));
  // "12 measured type checks took 48 min" when some runs have no numbers, "12 type checks took ..." when all have
  const what = count > 1 ? `${String(count)} ${partial ? 'measured ' : ''}${kinds}` : kinds;
  const head = `${count > 1 ? what : `${what.slice(0, 1).toUpperCase()}${what.slice(1)}`} took ${time}`;
  // Never more than the run's own time per run and program (calls-tree.ts did it): stacks side by side are limited by it.
  const own = new Map<string, number>();
  for (const group of groups) for (const { word, ms } of group.alone) own.set(word, (own.get(word) ?? 0) + ms);
  const named = [...own]
    .filter(([word, ms]) => ms > 0 && !REST.has(word) && (match === undefined || match(word)))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3);
  if (match !== undefined && named.length > 0)
    return `${named.map(([word, ms]) => `${word} itself: about ${callTime(ms)}`).join(', ')} of the ${time} ${kinds} took.`;
  if (named.length === 0) return `${head}.`;
  const parts = named.map(([word, ms], at) => `${word}${at === 0 ? ' itself about' : ''} ${callTime(ms)}`);
  return `${head}: ${parts.join(', ')}.`;
}

/** What the call meter said about this ferret (the page's own `meter`) and whether the ferret is still running (`live`). */
export interface MeterState {
  readonly meter: { readonly state: 'on' | 'off'; readonly why?: string | undefined };
  readonly live: boolean;
}

/**
 * The ONE thing said when the tree has nothing to show, closed and open: why the meter is off, in its own words; else a running ferret
 * that has nothing yet; else "Nothing was measured for this ferret".
 */
export function nothingText(state: MeterState): string {
  if (state.meter.state === 'off') return state.meter.why ?? 'The call meter is not running on this computer.';
  return state.live
    ? 'Measured from now on. Commands show up here as the ferret works.'
    : 'Nothing was measured for this ferret.';
}

/** Which sentence a pack's tree says when it has nothing to show (and which lines over it would only repeat it). */
export type PackEmpty = 'none-measured' | 'meter' | 'unread' | 'running' | 'stopped';

export function packEmptyKind(ferrets: TimePackCalls['ferrets'], state: MeterState): PackEmpty {
  // ferrets not read yet come first: what the reads so far hold is not what the pack holds (the daemon sends "off" while only the old ones were read)
  if (ferrets.partial + ferrets.unread > 0) return 'unread';
  if (ferrets.noReadings > 0) return 'none-measured';
  if (state.meter.state === 'off') return 'meter';
  return state.live ? 'running' : 'stopped';
}

/** The ONE sentence a pack's tree says when it has nothing to show: the pack form of {@link nothingText}, never about one ferret. */
export function packNothingText(ferrets: TimePackCalls['ferrets'], state: MeterState): string {
  switch (packEmptyKind(ferrets, state)) {
    case 'none-measured':
      return 'Nothing was measured for these ferrets. Commands are measured while they run, so older ones have no numbers.';
    case 'meter':
      return (state.meter.why ?? 'The call meter is not running on this computer.').replaceAll(
        'this ferret',
        'these ferrets',
      );
    case 'unread':
      return 'Not read far enough yet to show any command.';
    case 'running':
      return 'Measured from now on. Commands show up here as the ferrets work.';
    case 'stopped':
      return 'Nothing was measured for these ferrets.';
  }
}

/** The closed fold's one line: the sentence, or the one thing said when there is nothing to show. */
export function treeSummary(tree: CommandTree, state: MeterState): string {
  if (state.meter.state === 'off') return nothingText(state);
  return treeSentence(tree) ?? nothingText(state);
}

/** The one line that tells what the bars and numbers are (the heads carry no "at least" or "about"). */
export function legendLine(order: TreeOrder, view: TreeView): string {
  const over = view === 'program' ? ', over all kinds of work' : '';
  return order === 'time'
    ? `Itself: about the time a program had nothing running under it${over}. Programs that run side by side each count their own time. Processor and memory are of the program itself: processor is at least, memory is the largest single process.`
    : `Itself: processor time of the program itself, at least${over}. Memory is the largest single process, never a sum.`;
}

/** The two swatches of the key above the table: solid is the program itself, striped is what it started (a program row has only the first). */
export function keyLabels(view: TreeView): readonly string[] {
  return view === 'kind' ? ['Itself', 'What it started'] : ['Itself'];
}

const ferretCount = (count: number): string => `${String(count)} ferret${count === 1 ? '' : 's'}`;

/** The closed line of the pack's command tree: from what the page already knows, never from the tree it has not read. */
export const packTreeSummary = (ferrets: number): string => `What ran inside the commands of ${ferretCount(ferrets)}`;

/**
 * The one line over the pack's tree, only when something is missing: what the read limit left out, what could not be read, what the
 * meter has no numbers for, and what the pack's own limit of ferrets cut. Nothing missing: undefined.
 */
export function packTreeMissing(ferrets: TimePackCalls['ferrets'], empty?: PackEmpty): string | undefined {
  const parts = [
    ferrets.total > ferrets.shown ? `Showing ${String(ferrets.shown)} of ${String(ferrets.total)} ferrets.` : '',
    ferrets.partial + ferrets.unread > 0 && empty !== 'unread'
      ? `Read so far: ${String(ferrets.read)} of ${String(ferrets.shown)} ferrets.`
      : '',
    ferrets.unreadable > 0 ? `${ferretCount(ferrets.unreadable)} could not be read.` : '',
    ferrets.noReadings > 0 && empty !== 'none-measured'
      ? `${ferretCount(ferrets.noReadings)} ${ferrets.noReadings === 1 ? 'has' : 'have'} no readings.`
      : '',
  ].filter(part => part !== '');
  return parts.length === 0 ? undefined : parts.join(' ');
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

type RowKind = 'group' | 'node' | 'more' | 'not-told' | 'program' | 'in-kind';

export interface TreeRow {
  /** What a row is remembered by while it is open (unique in its table). */
  readonly id: string;
  readonly kind: RowKind;
  readonly depth: number;
  readonly label: string;
  /** Something is under it that can be shown. */
  readonly openable: boolean;
  readonly open: boolean;
  /** A program is typed and this row is above a hit: it is open and has no button (the hit and what is under it open and close as always). */
  readonly forced?: boolean;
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
  readonly words: readonly string[];
  /** What the program itself used (its own stack), and what everything under it used. */
  readonly cpuMs: number;
  readonly underCpuMs: number;
  readonly seenMs: number;
  readonly selfMs: number;
  /** A stack of its own was measured here; a parent no stack names has no processor time or "itself" of its own (a dash, never 0). */
  readonly measured: boolean;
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
  const made = new Map<string, { node: TreeNode | undefined; words: readonly string[]; kids: string[] }>();
  const top: string[] = [];
  const ensure = (words: readonly string[]): string => {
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
    const found = made.get(key) as { node: TreeNode | undefined; words: readonly string[]; kids: string[] };
    const kids = found.kids.map(build);
    const own = found.node;
    return {
      words: found.words,
      cpuMs: own?.cpuMs ?? 0,
      underCpuMs: sum(kids.map(kid => kid.cpuMs + kid.underCpuMs)),
      seenMs: Math.max(own?.seenMs ?? 0, ...kids.map(kid => kid.seenMs)),
      selfMs: own?.selfMs ?? 0,
      measured: own !== undefined,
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
export function treeTable(
  tree: CommandTree,
  order: TreeOrder,
  open: ReadonlySet<string>,
  openAll = false,
  match?: (word: string) => boolean,
): TreeRow[] {
  const by = (time: number, cpu: number): number => (order === 'time' ? time : cpu);
  const base = sum(tree.groups.map(group => by(group.wallMs, group.cpuMs)));
  const share = (value: number): string => pct(base <= 0 ? 0 : Math.min(1, value / base));
  const NO_BAR = { ownFrac: 0, waitFrac: 0 };
  const bar = (selfPart: number, startedPart: number): Pick<TreeRow, 'ownFrac' | 'waitFrac'> => {
    const ownFrac = part(selfPart, base);
    return { ownFrac, waitFrac: Math.min(1 - ownFrac, part(startedPart, base)) };
  };
  const groups = [...tree.groups].sort(
    (a, b) => by(b.wallMs, b.cpuMs) - by(a.wallMs, a.cpuMs) || a.group.localeCompare(b.group),
  );
  const rows: TreeRow[] = [];
  for (const group of groups) {
    const kept = match === undefined ? group.nodes : related(group.nodes, match);
    if (kept.length === 0) continue; // a program typed: only the kinds it ran in
    // The tree is built from ALL the kind's stacks and the rows are hidden after: a row above a hit keeps the numbers it has without the filter.
    const keep = new Set<string>();
    for (const node of kept) for (let n = 1; n <= node.words.length; n++) keep.add(node.words.slice(0, n).join('>'));
    const only = (items: readonly Built[]): Built[] =>
      items.filter(item => keep.has(item.words.join('>'))).map(item => ({ ...item, kids: only(item.kids) }));
    const built = match === undefined ? buildTree(group.nodes) : only(buildTree(group.nodes));
    // A hit, and a row above one, is never joined into "N more, under 1%": the program typed is always on screen.
    const isHit = (item: Built): boolean =>
      match !== undefined &&
      kept.some(
        node =>
          match(lastWord(node)) &&
          (stackId(node) === item.words.join('>') || stackId(node).startsWith(`${item.words.join('>')}>`)),
      );
    const id = groupId(group.group);
    // Rows above a hit stay open so the hit shows in its place.
    const above = new Set<string>();
    if (match !== undefined)
      for (const node of kept)
        if (match(lastWord(node)))
          for (let n = 1; n < node.words.length; n++) above.add(`${group.group}|${node.words.slice(0, n).join('>')}`);
    const told = match === undefined ? notTold(group) : 0; // a program typed: the part nobody was told about is not its
    const dash = (item: Built, text: string): string => (item.measured && hasTime(lastOf(item.words)) ? text : '–');
    const isOpen = openAll || open.has(id) || match !== undefined;
    const kindValue = by(group.wallMs, group.cpuMs);
    rows.push({
      id,
      kind: 'group',
      depth: 0,
      label: kindName(group.group),
      openable: built.length > 0 || told > 0,
      open: isOpen,
      forced: match !== undefined,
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
      const small = (item: Built): boolean =>
        !REST.has(lastOf(item.words)) && !isHit(item) && key(item) < kindValue / 100;
      const folded = sorted.filter(small);
      const shown = folded.length >= 2 ? sorted.filter(item => !small(item)) : sorted;
      const barOf = (selfMs: number, seenMs: number, cpu: number, under: number) =>
        order === 'time' ? bar(selfMs, Math.max(0, seenMs - selfMs)) : bar(cpu, under);
      // "Too quick to see" has no time of its own, so by time it has no share and no bar (not "0%").
      const noShare = (item: Built): boolean => order === 'time' && !hasTime(lastOf(item.words));
      const emit = (item: Built): void => {
        const rowId = `${group.group}|${item.words.join('>')}`;
        const isItemOpen = item.kids.length > 0 && (openAll || open.has(rowId) || above.has(rowId));
        rows.push({
          id: rowId,
          kind: 'node',
          depth,
          label: wordLabel(lastOf(item.words)),
          openable: item.kids.length > 0,
          open: isItemOpen,
          forced: above.has(rowId),
          time: !hasTime(lastOf(item.words)) || item.selfMs > item.seenMs ? '–' : callTime(item.seenMs),
          own: dash(item, callTime(item.selfMs)),
          cpu: item.measured ? callTime(item.cpuMs) : '–',
          memory: memoryText(item.peak),
          runs: String(item.runs),
          cpuMs: item.cpuMs,
          ...(noShare(item) ? NO_BAR : barOf(item.selfMs, item.seenMs, item.cpuMs, item.underCpuMs)),
          sharePct: noShare(item) ? '–' : share(key(item)),
        });
        if (isItemOpen) walk(item.kids, depth + 1, rowId);
      };
      for (const item of shown) emit(item);
      if (folded.length < 2) return;
      const moreId = `${parent}#more`;
      const isMoreOpen = openAll || open.has(moreId);
      const total = { self: sum(folded.map(item => item.selfMs)), cpu: sum(folded.map(item => item.cpuMs)) };
      rows.push({
        id: moreId,
        kind: 'more',
        depth,
        label: `${String(folded.length)} more, under 1%`,
        openable: true,
        open: isMoreOpen,
        time: '–', // rows that ran beside or after each other have no time of their own
        own: callTime(total.self),
        cpu: callTime(total.cpu),
        memory: memoryText(folded.reduce<number | null>((peak, item) => larger(peak, item.peak), null)),
        runs: String(Math.max(...folded.map(item => item.runs))),
        cpuMs: total.cpu,
        ownFrac: 0, // a joined row has no time of its own, so no percent and no bar: its rows ran beside or after each other
        waitFrac: 0,
        sharePct: '–',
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
  match?: (word: string) => boolean,
): TreeRow[] {
  interface One {
    own: number;
    cpu: number;
    peak: number | null;
    runs: number;
    /** A stack of its own was kept for it: without one (cut to the biggest 40) only its time alone is known, never its processor, memory or runs. */
    stacked: boolean;
  }
  interface Acc extends One {
    kinds: Map<CommandGroup, One>;
  }
  const words = new Map<string, Acc>();
  for (const group of tree.groups)
    for (const node of group.nodes) {
      const word = lastWord(node);
      const acc = words.get(word) ?? {
        own: 0,
        cpu: 0,
        peak: null,
        runs: 0,
        stacked: true,
        kinds: new Map<CommandGroup, One>(),
      };
      const kind = acc.kinds.get(group.group) ?? { own: 0, cpu: 0, peak: null, runs: 0, stacked: true };
      kind.cpu += node.cpuMs;
      kind.peak = larger(kind.peak, node.peakBytes);
      kind.runs = Math.max(kind.runs, node.runs);
      acc.kinds.set(group.group, kind);
      words.set(word, acc);
    }
  // The time with nothing under it, never more than the run's own time per run and program (calls-tree.ts did it). It is never cut, so a
  // program whose stack was folded into "other" (a pack has far more than 40 stacks) still has its row with its time: its processor,
  // memory and runs are not known, and say so.
  for (const group of tree.groups)
    for (const { word, ms } of group.alone) {
      const acc = words.get(word) ?? {
        own: 0,
        cpu: 0,
        peak: null,
        runs: 0,
        stacked: false,
        kinds: new Map<CommandGroup, One>(),
      };
      const kind = acc.kinds.get(group.group) ?? { own: 0, cpu: 0, peak: null, runs: 0, stacked: false };
      kind.own = ms;
      acc.kinds.set(group.group, kind);
      words.set(word, acc);
    }
  for (const acc of words.values()) {
    acc.stacked = [...acc.kinds.values()].some(kind => kind.stacked);
    for (const kind of acc.kinds.values()) {
      acc.own += kind.own;
      acc.cpu += kind.cpu;
      acc.peak = larger(acc.peak, kind.peak);
      acc.runs += kind.runs;
    }
  }
  const key = (item: One): number => (order === 'time' ? item.own : item.cpu);
  const ranked = [...words].sort((a, b) => key(b[1]) - key(a[1]) || a[0].localeCompare(b[0]));
  const kindsCpu = sum(tree.groups.map(group => group.cpuMs));
  // One base for the table: all the time programs had alone, or all the processor time of the kinds (what no program was told for too).
  const total = order === 'time' ? sum(ranked.filter(([word]) => hasTime(word)).map(([, acc]) => key(acc))) : kindsCpu;
  const NONE = { ownFrac: 0, waitFrac: 0 };
  /** No percent and no bar: "too quick to see" by time has no time of its own, and a program with no stack by processor has no processor figure. */
  const noShare = (word: string, item: One): boolean => (order === 'time' ? !hasTime(word) : !item.stacked);
  const bar = (item: One): Pick<TreeRow, 'ownFrac' | 'waitFrac'> => ({ ownFrac: part(key(item), total), waitFrac: 0 });
  const rows: TreeRow[] = [];
  for (const [word, acc] of ranked) {
    if (match !== undefined && !match(word)) continue; // a program typed: only the programs that match, with their full numbers
    const id = `word:${word}`;
    const rest = !hasTime(word); // "too quick to see" has no time of its own to say
    const isOpen = openAll || open.has(id);
    rows.push({
      id,
      kind: 'program',
      depth: 0,
      label: wordLabel(word),
      openable: acc.kinds.size > 0,
      open: isOpen,
      time: '–',
      own: rest ? '–' : callTime(acc.own),
      cpu: acc.stacked ? callTime(acc.cpu) : '–',
      memory: memoryText(acc.peak),
      // runs add up over the kinds, so one kind with no stack of its own would make the sum too small: a dash unless every kind has one
      runs: [...acc.kinds.values()].every(kind => kind.stacked) ? String(acc.runs) : '–',
      cpuMs: acc.cpu,
      ...(noShare(word, acc) ? NONE : bar(acc)),
      sharePct: noShare(word, acc) ? '–' : pct(part(key(acc), total)),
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
        own: rest ? '–' : callTime(kind.own),
        cpu: kind.stacked ? callTime(kind.cpu) : '–',
        memory: memoryText(kind.peak),
        runs: kind.stacked ? String(kind.runs) : '–',
        cpuMs: kind.cpu,
        ...(noShare(word, kind) ? NONE : bar(kind)),
        sharePct: noShare(word, kind) ? '–' : pct(part(key(kind), total)),
      });
  }
  const told = match === undefined ? sum(tree.groups.map(notTold)) : 0;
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
      ownFrac: order === 'cpu' ? part(told, total) : 0,
      waitFrac: 0,
      sharePct: order === 'cpu' ? pct(part(told, total)) : '–',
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
    tree.unmeasured > 0 ? `${String(tree.unmeasured)} shell runs have no tree (too short, shared or not measured)` : '',
    tree.noEnd > 0 ? `${String(tree.noEnd)} shell runs have no known end` : '',
    tree.leftOut > 0 ? `${String(tree.leftOut)} shorter shell runs are not in it` : '',
  ].filter(part => part !== '');
  return parts.length === 0 ? undefined : `${parts.join('; ')}.`;
}
