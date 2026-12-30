/**
 * WHAT THE FERRET LIST SHOWS, as pure decisions (today's sessions bar, over `ListedFerret`).
 *
 * WHICH FERRETS. A ferret that is over (stopped) is HIDDEN until the reader ticks "Show stopped". Nothing is cut by age:
 * a stopped ferret is still one you go back to for its transcript, which is why the tick exists and says how many it is
 * hiding. Two exceptions stay listed: the ferret on screen (a list that drops the page you are looking at reads as
 * broken) and a pinned one (a pin is the owner's own word that it matters).
 *
 * COUNTS ARE THE LIST'S OWN PREDICATE. A segment's number is the length of the list that choosing that segment would
 * draw, under the same stopped rule — never a total that stops matching the rows underneath it. "Show stopped (3)" is
 * likewise the stopped ferrets that tick would add under the kind chosen.
 *
 * A ferret whose record names no `mode` (one carried over from a record that never stamped it) is an AGENT, the one
 * reading every daemon reader gives it (`record.mode ?? 'auto'`: the session document, the auto-resume roster, a move's
 * resume), so it is counted and filtered under Agents and never silently under none of the kinds.
 *
 * NEEDS YOU. A ferret with open items waiting on the owner (the Agenda says which: `ferrets.needs-you`) is listed though
 * it is stopped (an unread row that vanished would be an unanswered ferret). While the device's "Group Needs you at the
 * top" is on, those ferrets gather into "Needs you" under Pinned, newest first, and are not repeated below; with it off
 * they stay in their folders, still marked. Nothing else puts a ferret there: a ferret parked on the owner is a status.
 *
 * PINNED ferrets lift into "Pinned" above everything, oldest pin first, and are not repeated below. The rest group by
 * folder, newest activity first inside a group, the busiest group first. Ferrets cannot read the Projects registry, so
 * which registered project a folder belongs to is Projects' answer (`ferrets.list-scope`): its key and name when it
 * covers the folder, else the normalised folder named by its base name.
 *
 * SUB-FERRETS. A ferret started by another (`parent`) is drawn UNDER its parent when both are in the same list (the same
 * Pinned, Needs you or folder group), collapsed behind the parent's chevron. Whatever is not nested under a listed
 * parent stays where it was: a child whose parent is pinned, filtered out or in another folder is a row of its own, so
 * no ferret ever vanishes into a collapsed branch it cannot be found in. A branch opens by itself while it holds the
 * open ferret or one that waits on the owner. The counts are unchanged: a child counts as the ferret it is.
 *
 * TAGS. While the device holds the list to one tag, only the ferrets that carry it are listed and counted, and the open one,
 * as everywhere. The line "Only <tag>" stands above the list for as long as that lasts.
 *
 * FOLDER MODE. While the focus names a group, only that group's ferrets are drawn (Pinned and Needs you included: a
 * focus is the reader's word that nothing else matters now). A focus on a folder no project covers and no ferret is in
 * is STALE (`scopeIsStale`) and the list asks Projects to drop it, once the registry has been read (`known`).
 */

import type { ModeFilter } from '@ferretry/app';
import {
  type FerretListGroupKey,
  type FerretListScopeSnapshot,
  type FerretNeedsYou,
  isMine,
  type ListedFerret,
} from '../../../contract/index.ts';
import { statusMark } from '../../lib/status-mark.tsx';
import { folderBaseName, normalizeFolder } from '../new-ferret/recent-folders.ts';

/** The two controls the list owns: which kind of ferret, and whether the stopped ones are listed. */
export interface FerretListFilter {
  readonly mode: ModeFilter;
  readonly showStopped: boolean;
}

/** Stopped ferrets hidden, only the ferrets a person drives: what a new device's list opens with. */
export const DEFAULT_LIST_FILTER: FerretListFilter = { mode: 'interactive', showStopped: false };

/** The owner pinned this ferret to the top of the list. */
export const isPinned = (ferret: ListedFerret): boolean => ferret.pinnedAt !== undefined;

/** Oldest pin first; the id breaks a tie so the order never shuffles between reads. */
export const byPinOrder = (left: ListedFerret, right: ListedFerret): number =>
  Date.parse(left.pinnedAt ?? '') - Date.parse(right.pinnedAt ?? '') || left.id.localeCompare(right.id);

/** The ferret is over: the status mark's own finished class, so the list and the mark never disagree. */
export const isStopped = (ferret: ListedFerret): boolean => statusMark(ferret).klass === 'finished';

/** Whether the ferret is the kind a segment asks for. Mine and Agents split the ferrets by who started them: no overlap. */
export const matchesMode = (ferret: ListedFerret, mode: ModeFilter): boolean =>
  mode === 'all' || (mode === 'interactive') === isMine(ferret);

/**
 * Which ferrets the list draws before the kind is chosen: everything live, the stopped ones only when ticked, a pinned
 * one always, and the open ferret always. `keep` names the open one; a caller that has none passes nothing.
 */
export const listedBeforeMode = (
  ferret: ListedFerret,
  { showStopped }: FerretListFilter,
  keep?: (ferret: ListedFerret) => boolean,
  needing?: NeedingYou,
): boolean =>
  keep?.(ferret) === true || showStopped || !isStopped(ferret) || isPinned(ferret) || needsYou(ferret, needing);

/** Which ferrets wait on the owner, by ferret id (`ferrets.needs-you`); absent when nobody says. */
export type NeedingYou = ReadonlyMap<string, FerretNeedsYou>;

/** The ferret has open items waiting on the owner. */
const needsYou = (ferret: ListedFerret, needing: NeedingYou | undefined): boolean => needing?.has(ferret.id) === true;

/** What the list reads of Needs you: who waits, and whether the device gathers them at the top. */
export interface NeedsYouRead {
  readonly needing: NeedingYou;
  readonly group: boolean;
}

/** Newest `latestAt` first; the id keeps the order from shuffling between reads. */
const byNeedsYouOrder =
  (needing: NeedingYou) =>
  (left: ListedFerret, right: ListedFerret): number =>
    Date.parse(needing.get(right.id)?.latestAt ?? '') - Date.parse(needing.get(left.id)?.latestAt ?? '') ||
    left.id.localeCompare(right.id);

/** How many ferrets each kind segment would draw. */
interface ModeCounts {
  readonly all: number;
  readonly interactive: number;
  readonly auto: number;
}

/** The tallies the filter controls print, from the ferrets already past the stopped rule. */
export interface ListTallies {
  readonly counts: ModeCounts;
  /** How many stopped ferrets switching on "Show stopped" would add under the kind chosen. */
  readonly hiddenStopped: number;
}

export const listTallies = (
  ferrets: readonly ListedFerret[],
  filter: FerretListFilter,
  keep?: (ferret: ListedFerret) => boolean,
  needing?: NeedingYou,
): ListTallies => {
  const listed = ferrets.filter(ferret => listedBeforeMode(ferret, filter, keep, needing));
  return {
    counts: {
      all: listed.length,
      auto: listed.filter(ferret => !isMine(ferret)).length,
      interactive: listed.filter(isMine).length,
    },
    hiddenStopped: ferrets.filter(
      ferret => !listedBeforeMode(ferret, filter, keep, needing) && matchesMode(ferret, filter.mode),
    ).length,
  };
};

/**
 * The filter the list draws with. A device that CHOSE a kind keeps it. A device that never did opens on Mine, unless Mine
 * is empty and other ferrets are listed: then it opens on All, so a new phone never greets the owner with "No ferrets of
 * yours" while the machine is full of agent-born ones. Nothing is written: the first tap on a segment is the choice.
 */
export const openingFilter = (
  chosen: ModeFilter | null | undefined,
  showStopped: boolean,
  ferrets: readonly ListedFerret[],
  keep?: (ferret: ListedFerret) => boolean,
  needing?: NeedingYou,
): FerretListFilter => {
  if (chosen !== null && chosen !== undefined) return { mode: chosen, showStopped };
  const { counts } = listTallies(ferrets, { ...DEFAULT_LIST_FILTER, showStopped }, keep, needing);
  return { mode: counts.interactive === 0 && counts.all > 0 ? 'all' : DEFAULT_LIST_FILTER.mode, showStopped };
};

/** What a row says of a ferret's tags: at most two words, the one the list is held to first, and how many it leaves out. */
export const rowTags = (
  tags: readonly string[],
  onlyTag: string | null,
): { readonly shown: readonly string[]; readonly more: number } => {
  const held = tags.filter(tag => tag === onlyTag);
  const shown = [...held, ...tags.filter(tag => tag !== onlyTag)].slice(0, 2);
  return { shown, more: tags.length - shown.length };
};

/** The tags on these ferrets with how many carry each, the most carried first. */
export const tagTallies = (
  ferrets: readonly ListedFerret[],
): readonly { readonly tag: string; readonly count: number }[] => {
  const counts = new Map<string, number>();
  for (const { tags = [] } of ferrets) for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag));
};

/** One folder's ferrets. */
export interface FerretGroup {
  readonly name: string;
  /** The group KEY (the normalised folder), not a display path. */
  readonly path: string;
  readonly rows: readonly ListedFerret[];
}

/** Newest life-sign first; a ferret with no readable instant sorts last rather than making the comparator `NaN`. */
const activityAt = (ferret: ListedFerret): number => {
  const parsed = Date.parse(ferret.stateAt);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
};

const byActivity = (left: ListedFerret, right: ListedFerret): number => activityAt(right) - activityAt(left);

/** Which group a folder files under, as the project provider says ("no say": the list's own folder grouping). */
export type GroupOf = (folder: string) => FerretListGroupKey | null;

/**
 * The group a ferret belongs to: the registered project that covers its folder, as the provider (`ferrets.list-scope`)
 * names it, else its normalised folder named by the folder's base name.
 */
export const groupOf = (ferret: ListedFerret, provided?: GroupOf): FerretListGroupKey => {
  // No folder here: the ferrets on linked machines file together, under a key no folder path can be.
  if (ferret.folder === undefined) return { key: 'linked-machines', name: 'on linked machines' };
  const registered = provided?.(ferret.folder);
  if (registered !== null && registered !== undefined) return registered;
  const key = normalizeFolder(ferret.folder);
  return { key, name: key === '' ? 'ungrouped' : folderBaseName(key) };
};

/** Groups by folder (or by registered project); rows newest first, the busiest group first and ties by name. */
export const groupByFolder = (ferrets: readonly ListedFerret[], provided?: GroupOf): readonly FerretGroup[] => {
  const groups = new Map<string, { name: string; path: string; rows: ListedFerret[] }>();
  for (const ferret of ferrets) {
    const { key, name } = groupOf(ferret, provided);
    const existing = groups.get(key);
    if (existing) existing.rows.push(ferret);
    else groups.set(key, { name, path: key, rows: [ferret] });
  }
  const ordered = [...groups.values()];
  for (const group of ordered) group.rows.sort(byActivity);
  return ordered.sort((left, right) => right.rows.length - left.rows.length || left.name.localeCompare(right.name));
};

export interface FerretListView extends ListTallies {
  /** The owner's pinned ferrets, oldest pin first: the "Pinned" group above all. Not repeated in `groups`. */
  readonly pinned: readonly ListedFerret[];
  /** Ferrets with open items, newest first: the "Needs you" group under Pinned. Empty when the device turned it off. */
  readonly needsYou: readonly ListedFerret[];
  readonly groups: readonly FerretGroup[];
}

/** The list's whole content in one pass: the groups and the tallies come from the same pool. */
export const ferretListView = (
  ferrets: readonly ListedFerret[],
  filter: FerretListFilter,
  keep?: (ferret: ListedFerret) => boolean,
  waiting?: NeedsYouRead,
  scoped?: FerretListScopeSnapshot,
): FerretListView => {
  const needing = waiting?.needing;
  const inScope = (ferret: ListedFerret): boolean =>
    scoped?.scope == null || groupOf(ferret, scoped.groupOf).key === scoped.scope;
  const drawn = ferrets.filter(
    ferret => listedBeforeMode(ferret, filter, keep, needing) && matchesMode(ferret, filter.mode) && inScope(ferret),
  );
  const unpinned = drawn.filter(ferret => !isPinned(ferret));
  const gathered =
    waiting === undefined || !waiting.group ? [] : unpinned.filter(ferret => needsYou(ferret, waiting.needing));
  return {
    pinned: drawn.filter(isPinned).sort(byPinOrder),
    needsYou: waiting === undefined ? [] : [...gathered].sort(byNeedsYouOrder(waiting.needing)),
    groups: groupByFolder(
      unpinned.filter(ferret => !gathered.includes(ferret)),
      scoped?.groupOf,
    ),
    ...listTallies(ferrets, filter, keep, needing),
  };
};

/** One row of the list with the sub-ferrets drawn under it. */
export interface FerretNode {
  readonly ferret: ListedFerret;
  readonly children: readonly FerretNode[];
}

/**
 * The rows as a forest: a ferret whose parent is in the same rows nests under it, in the order the rows came in. A
 * parent chain that loops back on itself (no daemon writes one) is not nested at all, so it can never recurse or drop
 * a row.
 */
export const nestRows = (rows: readonly ListedFerret[]): readonly FerretNode[] => {
  const byId = new Map(rows.map(ferret => [ferret.id, ferret] as const));
  const nestsUnder = (ferret: ListedFerret): boolean => {
    const seen = new Set<string>([ferret.id]);
    let at: ListedFerret | undefined = ferret;
    while (at?.parent !== undefined) {
      const up: ListedFerret | undefined = byId.get(at.parent);
      if (up === undefined) return at !== ferret;
      if (seen.has(up.id)) return false;
      seen.add(up.id);
      at = up;
    }
    return at !== ferret;
  };
  const nested = new Map<string, ListedFerret[]>();
  const roots: ListedFerret[] = [];
  for (const ferret of rows) {
    if (ferret.parent !== undefined && nestsUnder(ferret)) {
      const siblings = nested.get(ferret.parent);
      if (siblings === undefined) nested.set(ferret.parent, [ferret]);
      else siblings.push(ferret);
    } else roots.push(ferret);
  }
  const node = (ferret: ListedFerret): FerretNode => ({
    ferret,
    children: (nested.get(ferret.id) ?? []).map(node),
  });
  return roots.map(node);
};

/** Every ferret under a node, not the node itself. */
export const descendantsOf = (node: FerretNode): readonly ListedFerret[] =>
  node.children.flatMap(child => [child.ferret, ...descendantsOf(child)]);

/**
 * Whether a branch is open before the reader touches it: closed, unless it holds the open ferret or one that waits on
 * the owner (an answer that sat behind a collapsed row would be an unanswered ferret).
 */
export const openByDefault = (
  node: FerretNode,
  isOpen: (ferret: ListedFerret) => boolean,
  needing?: NeedingYou,
): boolean => descendantsOf(node).some(ferret => isOpen(ferret) || needsYou(ferret, needing));

/** The kind segments in the order they are drawn (Mine first: what a new device opens on), in the reader's words. */
export const MODE_SEGMENTS: readonly { readonly mode: ModeFilter; readonly label: string; readonly hint: string }[] = [
  { mode: 'interactive', label: 'Mine', hint: 'Mine — the ferrets you started or drive yourself' },
  { mode: 'all', label: 'All', hint: 'Every ferret' },
  { mode: 'auto', label: 'Agents', hint: 'Agents — autonomous ferrets that work unattended' },
];

/** How many ferrets the list would draw under All, when a narrower kind is chosen and draws none: the "Show all N" offer. */
export const showAllOffer = (filter: FerretListFilter, view: ListTallies): number =>
  filter.mode !== 'all' && view.counts[filter.mode] === 0 ? view.counts.all : 0;

/** What an empty list says: which kind found nothing, and how many stopped ferrets the tick would add. */
export const emptyMessage = (
  filter: FerretListFilter,
  hiddenStopped: number,
  onlyTag: string | null = null,
): string => {
  const kind = filter.mode === 'auto' ? 'agent ' : '';
  const of = filter.mode === 'interactive' ? ' of yours' : '';
  if (hiddenStopped > 0)
    return `No live ${kind}ferrets${of} — ${hiddenStopped} stopped. Switch on Show stopped in the ⋯ menu.`;
  if (onlyTag !== null) return `No ${kind}ferrets${of} with the tag ${onlyTag}.`;
  return filter.mode === 'all' ? 'No ferrets are running.' : `No ${kind}ferrets${of}.`;
};

/** A home directory, written the way a shell prompt writes it. */
const HOME_PREFIX = /^\/(?:home|Users)\/[^/]+(?=\/|$)/u;

/**
 * The row's directory line: the folder the ferret runs in, with a home directory shortened to `~`. The list truncates
 * it from the LEFT, so the worktree's own name — the part that differs — stays.
 */
export const ferretDirectory = (ferret: ListedFerret): string =>
  ferret.folder?.replace(HOME_PREFIX, '~') ?? `${ferret.machineFolder ?? ''} on a linked machine`;

/**
 * The focus names a folder this daemon does not know: no registered project covers it and no ferret files under it. A
 * folder that is known but has no ferrets right now is NOT stale (the list says it is empty); a deleted one is.
 */
export const scopeIsStale = (ferrets: readonly ListedFerret[], scoped: FerretListScopeSnapshot): boolean =>
  scoped.known &&
  scoped.scope !== null &&
  scoped.groupOf(scoped.scope) === null &&
  !ferrets.some(ferret => groupOf(ferret, scoped.groupOf).key === scoped.scope);

/**
 * THE ROW'S FOLDER SUFFIX. The group heading already names the project, so a row says where it runs only when that
 * differs: `null` when the ferret runs in the group's own folder, else its folder's own name (a worktree: `list-compact`);
 * the whole path is the row's tooltip. A name, not a path, because the suffix shares a narrow line with the title and a
 * path cut to a stub says nothing. A row outside any group (Pinned, Needs you) has no project to repeat, so it too names
 * its folder.
 */
export const folderSuffix = (
  ferret: Pick<ListedFerret, 'folder' | 'machineFolder'>,
  groupPath?: string,
): string | null => {
  // A ferret on a linked machine has no folder here: the folder's name there is all there is to say.
  if (ferret.folder === undefined) return ferret.machineFolder ?? null;
  const folder = normalizeFolder(ferret.folder);
  if (groupPath === undefined) return folder === '' ? null : folderBaseName(folder);
  if (folder === normalizeFolder(groupPath)) return null;
  return folderBaseName(folder);
};

/** The quota a row mentions only when it matters: percent used (5-hour or weekly) at or above this. */
export const QUOTA_CHIP_FROM_PERCENT = 50;

/**
 * What a row says of a ferret on a machine that cannot be reached: "Unreachable since 3:42 PM" (the day too, when it was
 * not today), and how many sends wait for it. A reachable machine, or this one, has no line.
 */
export function linkLine(ferret: Pick<ListedFerret, 'link'>, now: number, timeZone?: string): string | undefined {
  const { link } = ferret;
  if (link?.show !== 'unreachable') return undefined;
  const zone = timeZone === undefined ? {} : { timeZone };
  const since = Date.parse(link.since);
  const day = (ms: number): string => new Intl.DateTimeFormat('en-CA', { ...zone, dateStyle: 'short' }).format(ms);
  const time = new Intl.DateTimeFormat('en-US', { ...zone, hour: 'numeric', minute: '2-digit' }).format(since);
  const date = new Intl.DateTimeFormat('en-US', { ...zone, month: 'short', day: 'numeric' }).format(since);
  const when = day(since) === day(now) ? time : `${date}, ${time}`;
  const waiting = link.held === 0 ? '' : ` · ${link.held} ${link.held === 1 ? 'send waits' : 'sends wait'}`;
  return `Unreachable since ${when}${waiting}`;
}
