/**
 * THE PACK VIEW'S FACTS, as pure functions of the daemon's pack table (`GET /v1/ferrets/:ferretId/pack`): the words, the
 * figures, what is shown and what is held back. Nothing here reads a clock, a daemon or the DOM, so every rule is a unit
 * test, and the tree, the list, the ledger and the feed cannot disagree about the same ferret.
 *
 * Every figure the daemon MEASURED is shown as it is; a figure it did not measure is `undefined`, never 0, and the row's own
 * sentence (`spendWhy`, `costWhy`, `contextWhy`) says why. The one thing marked as not final is a cost: `~` for a ferret
 * still at work (its cost so far), `≥` for a floor (some calls could not be priced, or only part of the session is read).
 */
import type { PackAncestorRow, PackRow, PackSelfRow, PackTable } from '../../contract/index.ts';

/** The two ways to read a pack: the Graph (lines between the cards), or the same cards as a List. */
export type ViewMode = 'graph' | 'list';

/** A pack bigger than this many members starts with its ended ferrets hidden: nobody reads 300 finished rows first. */
export const MANY_MEMBERS = 12;
/** The most nodes the canvas draws; the rest are named in a sentence, never silently dropped. */
export const CANVAS_NODE_LIMIT = 150;
/** The rows a long list shows before "Show more", and how many each press adds. */
export const LIST_PAGE = 60;
/** The last-reported entries shown. */
export const FEED_LIMIT = 12;
/** The state-change lines shown (the daemon sends 50). */
export const LOG_LIMIT = 12;

type Member = PackRow | PackSelfRow;

/** How a member is doing, in the words the Pack view uses everywhere (the same as Info › Sub-ferrets). */
export type PackTone = 'working' | 'needs' | 'idle' | 'done' | 'starting';

export const toneOf = (row: Member): PackTone => {
  if (row.state === 'ended') return 'done';
  if (row.state === 'needs-you') return 'needs';
  if (row.state === 'waiting') return 'idle';
  return row.ferretState === 'starting' ? 'starting' : 'working';
};

const WORDS: Readonly<Record<PackTone, string>> = {
  working: 'Working',
  needs: 'Needs you',
  idle: 'Waiting',
  done: 'Ended',
  starting: 'Starting',
};
export const stateWord = (row: Member): string => WORDS[toneOf(row)];

/** `7.97M`, `70.2k`, `825k`, `812`: three significant figures where they fit. */
export function formatTokens(count: number): string {
  if (count < 1_000) return String(Math.round(count));
  if (count < 100_000) return `${(count / 1_000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1_000)}k`;
  if (count < 10_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/** `$8.83`; a price under a cent is `<$0.01`, never `$0.00`. */
export const formatCost = (usd: number): string => (usd > 0 && usd < 0.005 ? '<$0.01' : `$${usd.toFixed(2)}`);

/** How far a member's cost can be trusted: `final` once it ended and every call was priced. */
export type CostKind = 'none' | 'final' | 'running' | 'floor';

export const costKindOf = (member: Member): CostKind => {
  const spend = member.spend;
  if (spend?.costUsd === undefined) return 'none';
  if (spend.partial !== undefined || spend.unpricedCalls !== undefined) return 'floor';
  return member.state === 'ended' ? 'final' : 'running';
};

/** `~$1.20` for a ferret still at work, `≥$1.20` for a floor, `$1.20` when final; a total follows the same marks. */
const costMark = (kind: CostKind): string => (kind === 'running' ? '~' : kind === 'floor' ? '≥' : '');
export const formatMemberCost = (member: Member, usd: number): string =>
  `${costMark(costKindOf(member))}${formatCost(usd)}`;

/** A whole percent, or `undefined` when there is nothing to divide. */
export const percentOf = (part: number, whole: number): number | undefined =>
  whole > 0 ? Math.round((part / whole) * 100) : undefined;

/** The share of a member's input the cache served. */
export const cachePercent = (row: Member): number | undefined =>
  row.spend === undefined ? undefined : percentOf(row.spend.cachedInputTokens, row.spend.inputTokens);

/** The PR as one chip: its number and the one word that matters (`passing`, `CI failing`, `draft`, `merged`…). */
export interface PrChip {
  readonly label: string;
  readonly tone: 'ok' | 'err' | 'merged' | 'neutral' | 'warn';
}

export function prChip(pr: NonNullable<PackRow['pr']>): PrChip {
  const head = `#${pr.number}`;
  if (pr.state === 'merged') return { label: `${head} · merged`, tone: 'merged' };
  if (pr.state === 'closed') return { label: `${head} · closed`, tone: 'neutral' };
  if (pr.state === 'unknown') return { label: `${head} · state unknown`, tone: 'neutral' };
  if (pr.draft) return { label: `${head} · draft`, tone: 'neutral' };
  if (pr.checks === 'failing') return { label: `${head} · CI failing`, tone: 'err' };
  if (pr.checks === 'passing') return { label: `${head} · passing`, tone: 'ok' };
  if (pr.checks === 'pending') return { label: `${head} · checks running`, tone: 'warn' };
  return { label: `${head} · open`, tone: 'neutral' };
}

/** A node's task reference as the board writes it (`&F11924`), or `undefined`. */
export const taskRef = (row: Member): string | undefined => row.task?.ref;

/** The model's short name for a tight card: provider prefixes and date stamps cut, the rest as written. */
export const shortModel = (model: string): string =>
  model
    .replace(/^claude-/u, '')
    .replace(/-\d{8}$/u, '')
    .replace(
      /^(\w+)-(\d+)-(\d+)$/u,
      (_whole, name: string, major: string, minor: string) =>
        `${name.charAt(0).toUpperCase()}${name.slice(1)} ${major}.${minor}`,
    );

/** Totals over the whole pack, with an honest count of what the sum left out. */
export interface PackTotals {
  readonly members: number;
  readonly working: number;
  readonly needsYou: number;
  readonly idle: number;
  readonly done: number;
  readonly starting: number;
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  /** Dollars over the members Usage could price (each member's own figure may itself be running or a floor). */
  readonly costUsd: number;
  /** Members with no price at all (not read yet, unreadable, or nothing could be priced): the sum is a floor, not the whole. */
  readonly unpriced: number;
  /** Members whose own cost is a floor (some calls unpriced, or only part of the session read). */
  readonly floors: number;
  /** Members still at work whose cost is the cost so far. */
  readonly running: number;
  /** Members whose session is read only so far: every token and cost figure of theirs is a floor. */
  readonly partials: number;
  /** Members with no token reading at all. */
  readonly unmeasured: number;
  /** Members whose spend this device may not read: no number came for them, and the totals leave them out. */
  readonly hidden: number;
  /** Members with a token reading (counts really measured, even if the measure is zero): a total of tokens exists only above 0. */
  readonly measured: number;
  /** Members with a cost (even a cost of zero): a total cost exists only above 0, and is never made up from the accumulator's own 0. */
  readonly priced: number;
}

export function totalsOf(members: readonly Member[]): PackTotals {
  const totals = {
    members: members.length,
    working: 0,
    needsYou: 0,
    idle: 0,
    done: 0,
    starting: 0,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    costUsd: 0,
    unpriced: 0,
    floors: 0,
    running: 0,
    partials: 0,
    unmeasured: 0,
    hidden: 0,
    measured: 0,
    priced: 0,
  };
  for (const member of members) {
    const tone = toneOf(member);
    if (tone === 'working') totals.working += 1;
    else if (tone === 'needs') totals.needsYou += 1;
    else if (tone === 'idle') totals.idle += 1;
    else if (tone === 'done') totals.done += 1;
    else totals.starting += 1;
    if (member.spendHidden === true) {
      totals.hidden += 1;
      continue;
    }
    const spend = member.spend;
    if (spend === undefined) {
      totals.unmeasured += 1;
      totals.unpriced += 1;
      continue;
    }
    totals.measured += 1;
    totals.turns += spend.turns;
    totals.inputTokens += spend.inputTokens;
    totals.outputTokens += spend.outputTokens;
    totals.cachedInputTokens += spend.cachedInputTokens;
    if (spend.partial !== undefined) totals.partials += 1;
    if (spend.costUsd === undefined) totals.unpriced += 1;
    else {
      totals.priced += 1;
      totals.costUsd += spend.costUsd;
    }
    const kind = costKindOf(member);
    if (kind === 'floor') totals.floors += 1;
    else if (kind === 'running') totals.running += 1;
  }
  return totals;
}

/** Whether a total is only a floor of what the pack spent, because some member's cost is missing or incomplete. */
export const totalIsFloor = (totals: PackTotals): boolean => totals.unpriced > 0 || totals.floors > 0;

/**
 * The pack's total with its mark: `≥` when it is a floor, `~` while any ferret is still at work, else plain. `undefined` when
 * NO member has a cost: the sum then is only the accumulator's own 0, which is not a reading, so there is no number to show
 * ({@link totalWhy} says why). A floor is always over at least one really measured member.
 */
export const formatTotalCost = (totals: PackTotals): string | undefined =>
  totals.priced === 0
    ? undefined
    : `${totalIsFloor(totals) ? '≥' : totals.running > 0 ? '~' : ''}${formatCost(totals.costUsd)}`;

/** The token counts' mark: `≥` when some member has none or only part of its session is read; `undefined` when nothing was read. */
export const tokenFloor = (totals: PackTotals): '' | '≥' | undefined =>
  totals.measured === 0 ? undefined : totals.unmeasured + totals.partials > 0 ? '≥' : '';

/** One sentence on why a total is unavailable: the first distinct reason the members gave, and how many others there are. */
export function totalWhy(members: readonly Member[]): string {
  const reasons: string[] = [];
  for (const member of members) {
    if (member.spendHidden === true) continue;
    const why = member.spend?.costWhy ?? member.spendWhy;
    if (why !== undefined && !reasons.includes(why)) reasons.push(why);
  }
  const [first, ...others] = reasons;
  if (first === undefined)
    return members.length > 0 && members.every(member => member.spendHidden === true)
      ? 'Not shown to this device.'
      : 'Nothing has been read for these ferrets yet.';
  return others.length === 0
    ? first
    : `${first} (and ${others.length} other ${others.length === 1 ? 'reason' : 'reasons'})`;
}

/** What a total says when some members' spend was not sent to this device: they are in the count and not in the sum. */
export const hiddenNote = (totals: PackTotals): string | undefined =>
  totals.hidden === 0
    ? undefined
    : `${totals.hidden === 1 ? '1 ferret is' : `${totals.hidden} ferrets are`} not shown to this device and left out of this total`;

/** The pack as one table in tree order: the asked ferret first, then its rows. */
export const membersOf = (table: PackTable): readonly Member[] =>
  table.self === undefined ? table.rows : [table.self, ...table.rows];

/** Whether a pack starts with its ended ferrets hidden. */
export const defaultHideEnded = (table: PackTable): boolean =>
  table.rows.length + 1 > MANY_MEMBERS && table.rows.some(row => row.state === 'ended');

/**
 * The members to draw. With `hideEnded` an ended ferret is left out unless a live ferret sits below it (the tree must stay
 * connected); the first member, the ferret the page is for, is never left out. `hidden` is how many were left out, so the screen can say so.
 */
export function visibleMembers(
  members: readonly Member[],
  hideEnded: boolean,
): { readonly shown: readonly Member[]; readonly hidden: number } {
  if (!hideEnded) return { shown: members, hidden: 0 };
  const parentOf = new Map(members.map(member => [member.id, member.parent] as const));
  // The first member is the ferret the page was opened for: it is always drawn, ended or not.
  const keep = new Set<string>(members[0] === undefined ? [] : [members[0].id]);
  for (const member of members.slice(1)) {
    if (member.state === 'ended') continue;
    for (let id: string | undefined = member.id; id !== undefined && !keep.has(id); id = parentOf.get(id)) keep.add(id);
  }
  const shown = members.filter(member => keep.has(member.id));
  return { shown, hidden: members.length - shown.length };
}

/** A node in the pack tree: a member and the ids of its children, in table order. */
export interface PackNode {
  readonly member: Member;
  readonly children: readonly string[];
  /**
   * Set on the one extra child a ferret with many helpers gets, id `more:<parentId>`: the waiting ones folded into a chip
   * ("+6 waiting"). `member` is then only the first ferret it hides, so that it is never undefined; `count` is every ferret it
   * hides, the folded ones and everything under them.
   */
  readonly more?: {
    readonly count: number;
    readonly word: string;
    readonly parent: string;
    /** The reader unfolded them: the chip stays as the last child and folds them again; it hides nothing, so it adds nothing below. */
    readonly open?: boolean;
  };
}

/**
 * The tree over `members`: the first member is the root; a member whose parent is not among them hangs from the root, so a
 * helper whose lead was hidden is still drawn. Returns the nodes by id and the root's id. A cycle or a repeated id is cut.
 */
export function treeOf(members: readonly Member[]): {
  readonly root: string | undefined;
  readonly nodes: ReadonlyMap<string, PackNode>;
} {
  const root = members[0]?.id;
  const kids = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const member of members) {
    if (seen.has(member.id)) continue;
    seen.add(member.id);
    kids.set(member.id, []);
  }
  for (const member of members.slice(1)) {
    const parent =
      member.parent !== undefined && kids.has(member.parent) && member.parent !== member.id ? member.parent : root;
    const list = parent === undefined ? undefined : kids.get(parent);
    if (list !== undefined && !list.includes(member.id)) list.push(member.id);
  }
  const nodes = new Map<string, PackNode>();
  for (const member of members)
    if (!nodes.has(member.id)) nodes.set(member.id, { member, children: kids.get(member.id) ?? [] });
  return { root, nodes };
}

/** How deep each member sits under the root, by the same attachment rule as {@link treeOf}. */
export function depthsOf(members: readonly Member[]): ReadonlyMap<string, number> {
  const { root, nodes } = treeOf(members);
  const depth = new Map<string, number>();
  const queue: string[] = root === undefined ? [] : [root];
  if (root !== undefined) depth.set(root, 0);
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index] as string;
    for (const child of nodes.get(id)?.children ?? []) {
      if (depth.has(child)) continue;
      depth.set(child, (depth.get(id) ?? 0) + 1);
      queue.push(child);
    }
  }
  return depth;
}

/** The members that said something, newest report first: what the feed lists. */
export const reportsOf = (
  members: readonly Member[],
): readonly (Member & { readonly last: NonNullable<Member['last']> })[] =>
  members
    .filter((member): member is Member & { readonly last: NonNullable<Member['last']> } => member.last !== undefined)
    .sort((a, b) => Date.parse(b.last.at) - Date.parse(a.last.at) || a.name.localeCompare(b.name));

/** "40 of 300 shown": the sentence a bounded list ends with, or `undefined` when nothing is held back. */
export const heldBack = (shown: number, total: number, noun: string): string | undefined =>
  shown >= total ? undefined : `${total - shown} more ${noun} not shown`;

/** `2h 11m`, `38m`, `now`: how long ago, as the log writes it (no "ago": the column header says so). */
export function sinceWords(at: string, nowMs: number): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return '—';
  const minutes = Math.max(0, Math.floor((nowMs - ms) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * A ferret above the asked one as a member the tree can draw. It sits at depth 0 like the asked ferret: how far above it is
 * is its place in the chain, which the tree reads from the chain itself.
 */
const aboveMember = (row: PackAncestorRow): PackSelfRow => {
  const { above: _above, ...rest } = row;
  return { ...rest, depth: 0 };
};

/**
 * The tree over `members` with the ferrets above it hung as a chain from the oldest down to the asked ferret. `root` is where
 * the drawing starts (the oldest ferret above, else the asked ferret); `here` is the asked ferret, the one "you are here" marks.
 * A ferret above that is also a member (a malformed table) is not drawn twice.
 */
export function treeWithAbove(
  above: readonly PackSelfRow[],
  members: readonly Member[],
): {
  readonly root: string | undefined;
  readonly here: string | undefined;
  readonly nodes: ReadonlyMap<string, PackNode>;
} {
  const base = treeOf(members);
  const chain = above.filter(member => !base.nodes.has(member.id));
  if (base.root === undefined || chain.length === 0) return { root: base.root, here: base.root, nodes: base.nodes };
  const nodes = new Map(base.nodes);
  chain.forEach((member, index) => {
    nodes.set(member.id, { member, children: [chain[index + 1]?.id ?? base.root] as string[] });
  });
  return { root: chain[0]?.id, here: base.root, nodes };
}

/** The ferrets above the asked one, oldest first, as members. Empty when the table names none. */
export const ancestorsOf = (table: PackTable): readonly PackSelfRow[] => (table.ancestors ?? []).map(aboveMember);

/** What one card or row says of a member's work, in plain words: each field is a sentence part, never a bare number. */
export interface MemberFigures {
  /** `12 turns`, `turns not measured`, or `turns not shown`. */
  readonly turns: string;
  /** `1.2M in · 34k out`, `tokens not measured`, or `tokens not shown`. */
  readonly tokens: string;
  /** `80% of input from cache`, or `undefined` when there is nothing to divide. */
  readonly cached: string | undefined;
  /** `context 42% now`, `context 42% at the end`, `context not measured`, or `context not shown`. */
  readonly context: string;
  /** Why a figure is missing, in the daemon's own sentence; `undefined` when everything was measured. */
  readonly why: string | undefined;
}

export function figuresOf(member: Member): MemberFigures {
  const spend = member.spend;
  const floor = spend?.partial === undefined ? '' : '≥';
  const why =
    member.spendHidden === true
      ? (member.spendWhy ?? 'Not shown to this device.')
      : spend === undefined
        ? (member.spendWhy ?? 'No spend was read for this ferret.')
        : spend.partial;
  const context = member.context;
  const cachedShare = cachePercent(member);
  // A figure this device may not read is "not shown", never "not measured": it exists, it is just not for this caller.
  const absent = member.spendHidden === true ? 'not shown' : 'not measured';
  return {
    turns: spend === undefined ? `turns ${absent}` : `${floor}${spend.turns} ${spend.turns === 1 ? 'turn' : 'turns'}`,
    tokens:
      spend === undefined
        ? `tokens ${absent}`
        : `${floor}${formatTokens(spend.inputTokens)} in · ${formatTokens(spend.outputTokens)} out`,
    cached: cachedShare === undefined ? undefined : `${cachedShare}% of input from cache`,
    context:
      context === undefined
        ? `context ${absent}`
        : `context ${Math.round(context.percent)}% ${context.basis === 'now' ? 'now' : 'at the end'}`,
    why: context === undefined && why === undefined ? member.contextWhy : why,
  };
}
