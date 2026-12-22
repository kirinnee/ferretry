/**
 * FIND, as the person reads it (https://ferretry-registry.pages.dev/add-and-find/): one search box, filters by kind, list
 * and what is already here, and one row per item. Pure functions over the engine's answer (`RegistryFindAnswer`): the words,
 * the filters, the quiet line for a late list and the sentence for each empty case.
 *
 * Everything a list wrote (a name, a line of text, a list's name, a note) is OUTSIDE TEXT. It is only ever put in a text
 * node here: never a link, never markup, never an attribute that runs.
 */

import {
  REGISTRY_FIND_DEFAULT_LIMIT,
  REGISTRY_FIND_NOT_REVIEWABLE,
  type RegistryFindItem,
  type RegistryFindList,
  type RegistryFindListType,
  type RegistryPublishedKind,
} from '../../../contract/index.ts';
import { relativeWords } from '../../shell.ts';

// ── Words ────────────────────────────────────────────────────────────────────────────────────────

export const FIND_TITLE = 'Find';
export const FIND_SEARCH_LABEL = 'Search every list';
export const FIND_PLACEHOLDER = 'Search by name or what it does';
export const KIND_FILTER_LABEL = 'Kind';
export const LIST_FILTER_LABEL = 'List';
const ALL_KINDS = 'All';
const ALL_LISTS = 'Every list';
export const DOWNLOADED_FILTER = 'Downloaded';
const DOWNLOAD_BUTTON = 'Download';
const UPDATE_BUTTON = 'Update';
const DOWNLOADED_BADGE = 'Downloaded';
const NOT_SIGNED_BADGE = 'Not signed';
const SCREENS_BADGE = 'Has screens';
export const SHOW_MORE = 'Show more';
export const LOADING_MORE = 'Loading more…';
export const LOADING_RESULTS = 'Searching…';
export const OPENING = 'Opening…';
/** The one sentence for an item that cannot be opened for review here: the row, `fy item show` and `fy item get` all say it. */
export const CANNOT_REVIEW = REGISTRY_FIND_NOT_REVIEWABLE;
export const RESULTS_LABEL = 'Results';
/** Beside the rows while any list is still being read for the first time: the count so far is not the whole answer. */
export const INDEXING_BESIDE_ROWS = 'Still indexing: more may appear here as the lists are read.';
/** Beside rows from the registries this browser joined, when this machine's own search could not answer. */
export const FAILED_BESIDE_ROWS =
  'This machine could not be searched just now. These come from the registries you joined.';

/** The one thing a person can press in an empty or failed state. */
interface NextStep {
  readonly label: string;
  readonly action: 'add-registry' | 'clear-filters' | 'retry' | 'check-again';
}

export interface EmptyState {
  readonly kind: 'first-run' | 'no-match' | 'indexing' | 'offline' | 'unreachable' | 'failed' | 'lists-failed';
  readonly sentence: string;
  readonly next: NextStep;
}

// ── Kinds ────────────────────────────────────────────────────────────────────────────────────────

export type KindFilter = 'all' | RegistryPublishedKind;

export const KIND_CHIPS: readonly { readonly key: KindFilter; readonly label: string }[] = [
  { key: 'all', label: ALL_KINDS },
  { key: 'mcp', label: 'MCP' },
  { key: 'skill', label: 'Skills' },
  { key: 'tool', label: 'Tools' },
  { key: 'plugin', label: 'Plugins' },
];

const KIND_WORD: Readonly<Record<RegistryPublishedKind, string>> = {
  mcp: 'MCP server',
  skill: 'Skill',
  tool: 'Tool',
  plugin: 'Plugin',
};

const kindWord = (kind: RegistryPublishedKind): string => KIND_WORD[kind];

// ── The filter and the query it makes ───────────────────────────────────────────────────────────

export interface FindFilter {
  /** What the person typed; the engine bounds and ranks it. */
  readonly q: string;
  readonly kind: KindFilter;
  /** One list's id, or `all`. */
  readonly list: string;
  /** Only what is already downloaded here. */
  readonly downloaded: boolean;
}

export const EMPTY_FILTER: FindFilter = { q: '', kind: 'all', list: 'all', downloaded: false };

/** Whether anything narrows the search: the words of a "no match" sentence and its next step depend on it. */
export const isNarrowed = (filter: FindFilter): boolean =>
  filter.q.trim() !== '' || filter.kind !== 'all' || filter.list !== 'all' || filter.downloaded;

/** The same filter as a stable key: a change of it starts a new search. */
export const filterKey = (filter: FindFilter): string =>
  JSON.stringify([filter.q.trim(), filter.kind, filter.list, filter.downloaded]);

/** The query string of `GET /v1/registry-find` (a field left out does not narrow). */
export function findQueryString(filter: FindFilter, cursor?: string, limit = REGISTRY_FIND_DEFAULT_LIMIT): string {
  const params = new URLSearchParams();
  const q = filter.q.trim();
  if (q !== '') params.set('q', q);
  if (filter.kind !== 'all') params.set('kind', filter.kind);
  if (filter.list !== 'all') params.set('list', filter.list);
  if (filter.downloaded) params.set('installed', 'true');
  if (limit !== REGISTRY_FIND_DEFAULT_LIMIT) params.set('limit', String(limit));
  if (cursor !== undefined) params.set('cursor', cursor);
  const text = params.toString();
  return text === '' ? '/v1/registry-find' : `/v1/registry-find?${text}`;
}

// ── Pages ────────────────────────────────────────────────────────────────────────────────────────

/** Adds a page after the rows already shown. A row the engine gives twice (the index moved between pages) shows once. */
export function appendPage(
  rows: readonly RegistryFindItem[],
  page: readonly RegistryFindItem[],
): readonly RegistryFindItem[] {
  const seen = new Set(rows.map(row => row.id));
  const fresh = page.filter(row => !seen.has(row.id));
  return fresh.length === 0 ? rows : [...rows, ...fresh];
}

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────────

export interface FindRow {
  readonly id: string;
  readonly name: string;
  readonly summary: string | undefined;
  readonly version: string | undefined;
  /** "Skill · from MCP Registry", or "Skill · from Mine (your registry)": a public list is not said to be one twice. */
  readonly from: string;
  readonly badges: readonly string[];
  readonly installed: boolean;
  readonly update: boolean;
  /** `Download` for something new, `Update` for something with a newer version, none when it is already here and current. */
  readonly action: string | undefined;
  readonly item: RegistryFindItem;
}

const LIST_TYPE_WORD: Readonly<Record<RegistryFindListType, string>> = {
  yours: 'your registry',
  joined: 'joined registry',
  public: 'public list',
};

const listTypeWord = (type: RegistryFindListType): string => LIST_TYPE_WORD[type];

/** The one sentence on a list shown from this device's saved copy (the quiet line adds how old the copy is). */
export const PHONE_COPY_NOTE = 'From the copies on this device';
const NOT_SAVED_BADGE = 'Not saved on this device';

export function findRow(item: RegistryFindItem, phone?: 'saved' | 'list-only'): FindRow {
  // Signed is the normal case and stays in the item's sheet; Update is what the button says. Only what is unusual is a badge.
  const badges: string[] = [];
  if (!item.signed) badges.push(NOT_SIGNED_BADGE);
  if (item.screens) badges.push(SCREENS_BADGE);
  if (item.installed) badges.push(DOWNLOADED_BADGE);
  if (phone === 'list-only') badges.push(NOT_SAVED_BADGE);
  const held = item.list.type === 'public' ? '' : ` (${listTypeWord(item.list.type)})`;
  return {
    id: item.id,
    name: item.name,
    summary: item.summary,
    version: item.version,
    from: `${kindWord(item.kind)} · from ${item.list.name}${held}`,
    badges,
    installed: item.installed,
    update: item.update,
    action: item.update ? UPDATE_BUTTON : item.installed ? undefined : DOWNLOAD_BUTTON,
    item,
  };
}

// ── Lists: the chips and the one quiet line each late or failed list gets ───────────────────────

export interface ListChip {
  readonly key: string;
  readonly label: string;
}

/** `Every list`, then each list the engine asked, in its own order. A chosen list that has since gone stays, so it can be left. */
export function listChips(lists: readonly RegistryFindList[], chosen: string): readonly ListChip[] {
  const chips: ListChip[] = [{ key: 'all', label: ALL_LISTS }];
  for (const list of lists) chips.push({ key: list.id, label: list.name });
  if (chosen !== 'all' && !lists.some(list => list.id === chosen)) chips.push({ key: chosen, label: chosen });
  return chips;
}

/** One quiet line per list that is late or failed, or has a note of its own. Never a reason to hide another list's rows. */
export function listLines(lists: readonly RegistryFindList[], nowMs: number): readonly string[] {
  const lines: string[] = [];
  for (const list of lists) {
    if (list.state === 'ready') {
      // A list may say something even when it is current ("Only the first 5,000 items"): shown as the list gave it.
      if (list.note === PHONE_COPY_NOTE)
        lines.push(
          list.readAt === undefined
            ? `${list.name}: ${PHONE_COPY_NOTE}.`
            : `${list.name}: ${PHONE_COPY_NOTE}, checked ${relativeWords(list.readAt, nowMs)}.`,
        );
      else if (list.note !== undefined) lines.push(`${list.name}: ${list.note}`);
      continue;
    }
    const read = list.readAt === undefined ? undefined : relativeWords(list.readAt, nowMs);
    if (list.state === 'late') {
      const base =
        read === undefined
          ? `${list.name} is late: it has not been read yet.`
          : `${list.name} is late: last read ${read}.`;
      lines.push(list.note === undefined ? base : `${base} ${list.note}`);
    } else {
      const base = `${list.name} could not be read${read === undefined ? '' : `: last read ${read}`}.`;
      lines.push(list.note === undefined ? base : `${base} ${list.note}`);
    }
  }
  return lines;
}

// ── Empty and failed states ──────────────────────────────────────────────────────────────────────

export type FailureKind = 'offline' | 'unreachable' | 'failed';

export interface EmptyInput {
  readonly filter: FindFilter;
  readonly answer: { readonly lists: readonly RegistryFindList[]; readonly indexing: boolean } | undefined;
  /** What went wrong when there is no answer at all. */
  readonly failure: FailureKind | undefined;
}

/**
 * The one sentence and the one next step for a screen with no rows. Each of first run, nothing found, still indexing and
 * offline has its own; the order is: what failed, what is being built, what the person asked, then an empty machine.
 */
export function emptyState({ filter, answer, failure }: EmptyInput): EmptyState {
  if (failure === 'offline')
    return {
      kind: 'offline',
      sentence: 'You are offline. Find shows what this machine knows once it can be reached.',
      next: { label: 'Try again', action: 'retry' },
    };
  if (failure === 'unreachable')
    return {
      kind: 'unreachable',
      sentence: 'This machine didn’t answer. Check that it is awake.',
      next: { label: 'Try again', action: 'retry' },
    };
  if (failure === 'failed')
    return {
      kind: 'failed',
      sentence: 'Find could not search just now.',
      next: { label: 'Try again', action: 'retry' },
    };
  if (answer?.indexing === true)
    return {
      kind: 'indexing',
      sentence: 'Still indexing. Results appear here as the lists are read.',
      next: { label: 'Check again', action: 'check-again' },
    };
  if (answer !== undefined && everyListFailed(answer.lists))
    return {
      kind: 'lists-failed',
      sentence: 'None of the lists could be read just now.',
      next: { label: 'Try again', action: 'retry' },
    };
  if (isNarrowed(filter)) {
    const q = filter.q.trim();
    return {
      kind: 'no-match',
      sentence: q === '' ? 'Nothing matches these filters.' : `Nothing matches “${q}”.`,
      next: { label: 'Clear filters', action: 'clear-filters' },
    };
  }
  return {
    kind: 'first-run',
    sentence: 'There is nothing to find yet. Add a registry or a public list and its items appear here.',
    next: { label: 'Add a registry', action: 'add-registry' },
  };
}

/** The ferret that keeps an empty screen company, when its state is one a ferret can say something true about. */
export const ferretOf = (kind: EmptyState['kind']): 'peek' | 'worried' | 'sleep' | undefined =>
  kind === 'first-run' ? 'peek' : kind === 'offline' ? 'worried' : kind === 'unreachable' ? 'sleep' : undefined;

/** Whether every list the engine asked failed, so a screen with no rows says so rather than "nothing found". */
export const everyListFailed = (lists: readonly RegistryFindList[]): boolean =>
  lists.length > 0 && lists.every(list => list.state === 'failed');

/**
 * What the count says. While more pages wait, a total would be a guess (the engine does not count), so it says how far the
 * list has been shown; on the last page it says how many there are. While lists are still being read for the first time it
 * is only "found so far", never a final-looking count.
 */
export function resultsSummary(shown: number, more: boolean, partial = false): string {
  if (partial) return `${String(shown)} found so far`;
  if (more) return `Showing the first ${String(shown)}`;
  return `${String(shown)} ${shown === 1 ? 'result' : 'results'}`;
}
