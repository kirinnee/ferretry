/**
 * LIVE LISTS in Find: the registries THIS BROWSER has joined, read over its own membership (the way "Add skills" reads
 * them), so an item nobody downloaded to the machine is still found.
 *
 * - Each registry is read on its own, all at once, bounded in time, rows and bytes; one that is slow or unreachable is
 *   named in the page's quiet line and never holds up the others or the page.
 * - Search and filters run here with the SAME rules as the machine's index: exact name, then starts-with, then text; the
 *   same folding; downloaded first.
 * - Nothing is stored here. A registry whose publisher cannot be reached is shown from the copies SAVED on this device,
 *   with their age, and a row whose item body was never saved says so. Nothing read over a membership is ever sent to the
 *   machine.
 * - What a registry wrote is outside text: it is cut and cleaned to one plain line before it is shown, as the index does.
 */

import {
  REGISTRY_FIND_KEY_MAX_LENGTH,
  REGISTRY_FIND_MAX_LISTS,
  REGISTRY_FIND_NAME_MAX_LENGTH,
  REGISTRY_FIND_QUERY_MAX_LENGTH,
  REGISTRY_FIND_SUMMARY_MAX_LENGTH,
  REGISTRY_PUBLISHED_KINDS,
  type RegistryFindItem,
  type RegistryFindList,
} from '../../../contract/index.ts';
import { HIDDEN_IN_LINE } from '../../../contract/wire/index.ts';
import type { MemberSubscription } from '../../lib/member-keys.ts';
import type { SharedRegistryView } from '../shared/shared-controller.ts';
import { isRefused } from '../shared/shared-screens-model.ts';
import { type FindFilter, PHONE_COPY_NOTE } from './find-model.ts';
import type { SharedPort } from './find-open.ts';
import { publicRegistries } from '../../lib/public-registries.ts';
import type { PublicRegistryController } from '../public/public-registry.ts';

/** How long one registry has to answer before the page names it as late and goes on. */
export const LIVE_TIMEOUT_MS = 8_000;
/** The most rows kept from every joined registry together. */
const LIVE_MAX_ROWS = 5_000;
/** The most text kept from any one registry, and from all of them together. */
const LIVE_MAX_REGISTRY_BYTES = 256 * 1024;
const LIVE_MAX_BYTES = 2 * 1024 * 1024;
/** The most publishers read at once. */
const LIVE_MAX_PUBLISHERS = 32;

const LIVE_LOCKED_NOTE = 'It is locked. Open Sharing › Subscriptions to unlock it.';
const LIVE_CUT_NOTE = 'Only the first part of it is searched here.';
const LIVE_TIMED_OUT = 'late';

/** What opening a live row needs: the same reference an install is made from. */
export interface LiveTarget {
  readonly sheet: 'shared-item';
  readonly publisher: string;
  readonly registryId: string;
  readonly itemId: string;
  readonly version: number;
}

/** One item of a joined registry, shaped like a row the index would answer, with what it needs to be searched and opened. */
export interface LiveRow {
  readonly item: RegistryFindItem;
  /** Only a row shown from a saved copy: whether the item itself is saved on this device or only its line in the list. */
  readonly phone?: 'saved' | 'list-only';
  readonly target: LiveTarget;
  readonly nameFold: string;
  /** The part of the name after its last `/`: `com.mobbin/mobbin` is looked up as `mobbin`. */
  readonly sort: string;
  readonly haystack: string;
}

export interface LiveRead {
  readonly rows: readonly LiveRow[];
  /** One entry per registry read, and one per publisher that did not answer: late, failed or locked ones carry a note. */
  readonly lists: readonly RegistryFindList[];
}

export const NO_LIVE: LiveRead = { rows: [], lists: [] };

// ── Text, folded the way the index folds it ─────────────────────────────────────────────────────

const HIDDEN = new RegExp(HIDDEN_IN_LINE.source, 'gu');

/** `raw` as one plain line of at most `max` characters, or undefined when nothing readable is left. */
function plainLine(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const line = raw
    .slice(0, max * 4)
    .toWellFormed()
    .replace(/\s+/gu, ' ')
    .replace(HIDDEN, '')
    .trim();
  const cut = line.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  const whole = last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
  return whole.trimEnd() || undefined;
}

/** One spelling for each character, no case. */
const foldText = (text: string): string => text.normalize('NFKC').toLowerCase();

/** What was typed, as it is compared: bounded, plain, folded. */
const foldQuery = (q: string): string => foldText(plainLine(q, REGISTRY_FIND_QUERY_MAX_LENGTH) ?? '');

const shortName = (folded: string): string =>
  (folded.slice(folded.lastIndexOf('/') + 1) || folded).slice(0, REGISTRY_FIND_NAME_MAX_LENGTH);

// ── The id a row has in the machine's index ─────────────────────────────────────────────────────

const toBase64Url = (bytes: Uint8Array): string => {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};

/**
 * The id the machine's index gives an item of that list (`fit_` and the first 22 characters of the SHA-256 of
 * `<list> NUL <key>`), so the same item read both ways is ONE row.
 */
async function findItemId(list: string, key: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${list}\0${key}`));
  return `fit_${toBase64Url(new Uint8Array(digest)).slice(0, 22)}`;
}

// ── Reading ─────────────────────────────────────────────────────────────────────────────────────

const byteLength = (...parts: readonly (string | undefined)[]): number =>
  parts.reduce((sum, part) => sum + (part === undefined ? 0 : new TextEncoder().encode(part).length), 0);

const publishedKind = (kind: string): RegistryFindItem['kind'] | undefined =>
  REGISTRY_PUBLISHED_KINDS.find(known => known === kind);

type Browse = Awaited<ReturnType<SharedPort['browse']>>;

/** Runs `work`; answers `late` when it has not finished by the deadline (the work itself is left to end by itself). */
async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof LIVE_TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof LIVE_TIMED_OUT>(resolve => {
    timer = setTimeout(() => resolve(LIVE_TIMED_OUT), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const problemList = (id: string, name: string, state: 'late' | 'failed', note?: string): RegistryFindList => ({
  id,
  name,
  type: 'joined',
  state,
  ...(note === undefined ? {} : { note }),
});

interface LiveOptions {
  readonly now: () => number;
  readonly timeoutMs?: number;
  readonly guests?: Pick<PublicRegistryController, 'list' | 'browse'>;
}

/**
 * Reads every registry this browser has joined. Never throws and never waits longer than the deadline for any one of
 * them: whatever did not answer is a late or failed list with one plain sentence.
 */
export async function readLive(
  members: SharedPort,
  { now, timeoutMs = LIVE_TIMEOUT_MS, guests = publicRegistries() }: LiveOptions,
): Promise<LiveRead> {
  const guestRead = readGuests(guests, now, timeoutMs);
  const listed = await within(
    members.list().catch(() => []),
    timeoutMs,
  );
  const subscriptions = listed === LIVE_TIMED_OUT ? [] : listed.slice(0, LIVE_MAX_PUBLISHERS);
  const reads = await Promise.all(
    subscriptions.map(async subscription => {
      const label = plainLine(subscription.ownLabel, 80) ?? 'A joined registry';
      const id = `member:${subscription.daemonId}`.slice(0, 128);
      if (isRefused(subscription)) return { lists: [problemList(id, label, 'failed', LIVE_LOCKED_NOTE)], rows: [] };
      const asked: Browse | typeof LIVE_TIMED_OUT = await within(
        members
          .browse(subscription)
          .catch((): Browse => ({ kind: 'failed', problem: { kind: 'unreachable', sentence: 'It did not answer.' } })),
        timeoutMs,
      );
      // A publisher that did not answer in time is read from this phone's saved copy, when it holds one.
      const unanswered = asked === LIVE_TIMED_OUT || (asked.kind === 'failed' && asked.problem.kind === 'unreachable');
      const browsed = unanswered ? await savedOr(members, subscription, asked) : asked;
      if (browsed === LIVE_TIMED_OUT) return { lists: [problemList(id, label, 'late')], rows: [] };
      if (browsed.kind === 'refused') return { lists: [problemList(id, label, 'failed', LIVE_LOCKED_NOTE)], rows: [] };
      if (browsed.kind === 'failed')
        return {
          lists: [problemList(id, label, 'failed', plainLine(browsed.problem.sentence, 280))],
          rows: [],
        };
      return await readViews(subscription, label, browsed.value.registries, now);
    }),
  );
  const publicRead = await guestRead;
  return capLive({
    rows: [...reads.flatMap(read => read.rows), ...publicRead.rows],
    lists: [...reads.flatMap(read => read.lists), ...publicRead.lists],
  });
}

/** Public follows are always read live. They never enter the member offline-copy path. */
async function readGuests(
  guests: Pick<PublicRegistryController, 'list' | 'browse'>,
  now: () => number,
  timeoutMs: number,
): Promise<LiveRead> {
  const listed = await within(
    guests.list().catch(() => []),
    timeoutMs,
  );
  if (listed === LIVE_TIMED_OUT) return NO_LIVE;
  const reads = await Promise.all(
    listed.slice(0, LIVE_MAX_PUBLISHERS).map(async sub => {
      const asked = await within(
        guests.browse(sub).catch(() => undefined),
        timeoutMs,
      );
      if (asked === LIVE_TIMED_OUT || asked?.kind !== 'ok')
        return {
          rows: [],
          lists: [
            {
              id: sub.registryId,
              name: plainLine(sub.ownLabel, 80) ?? 'Public registry',
              type: 'public' as const,
              state: asked === LIVE_TIMED_OUT ? ('late' as const) : ('failed' as const),
              note: 'This registry is not available.',
            },
          ],
        };
      return readViews(sub, sub.ownLabel, [asked.value], now, 'public');
    }),
  );
  return { rows: reads.flatMap(read => read.rows), lists: reads.flatMap(read => read.lists) };
}

/** The saved copy of a publisher that did not answer, or what it answered with when this phone holds no copy. */
async function savedOr(
  members: SharedPort,
  subscription: MemberSubscription,
  asked: Browse | typeof LIVE_TIMED_OUT,
): Promise<Browse | typeof LIVE_TIMED_OUT> {
  const saved = await members.savedBrowse(subscription).catch(() => undefined);
  return saved?.kind === 'ok' ? saved : asked;
}

/** The rows and lists of one publisher's registries, read live or from this phone's saved copy. */
async function readViews(
  subscription: Pick<MemberSubscription, 'daemonId'>,
  label: string,
  views: readonly SharedRegistryView[],
  now: () => number,
  type: 'joined' | 'public' = 'joined',
): Promise<{ lists: RegistryFindList[]; rows: LiveRow[] }> {
  const lists: RegistryFindList[] = [];
  const rows: LiveRow[] = [];
  for (const view of views) {
    const name = plainLine(view.name, 80) ?? label;
    if (view.manifest === undefined || view.signed === undefined) {
      lists.push(problemList(view.registryId, name, 'failed', plainLine(view.problem, 280)));
      continue;
    }
    let bytes = 0;
    let cut = false;
    for (const entry of view.manifest.items) {
      const kind = publishedKind(entry.kind);
      const title = plainLine(entry.name, REGISTRY_FIND_NAME_MAX_LENGTH);
      if (kind === undefined || title === undefined) continue;
      const summary = plainLine(entry.summary, REGISTRY_FIND_SUMMARY_MAX_LENGTH);
      const version = String(entry.version);
      bytes += byteLength(title, summary, version, entry.itemId);
      if (bytes > LIVE_MAX_REGISTRY_BYTES || entry.itemId.length > REGISTRY_FIND_KEY_MAX_LENGTH) {
        cut = true;
        break;
      }
      const nameFold = foldText(title);
      rows.push({
        item: {
          id: await findItemId(view.registryId, entry.itemId),
          kind,
          name: title,
          ...(summary === undefined ? {} : { summary }),
          version,
          list: { id: view.registryId, name, type },
          signed: true,
          installed: false,
          update: false,
          screens: false,
        },
        ...(view.offline === true
          ? { phone: view.saved?.itemIds.includes(entry.itemId) === true ? ('saved' as const) : ('list-only' as const) }
          : {}),
        target: {
          sheet: 'shared-item',
          publisher: subscription.daemonId,
          registryId: view.registryId,
          itemId: entry.itemId,
          version: entry.version,
        },
        nameFold,
        sort: shortName(nameFold),
        haystack: summary === undefined ? nameFold : `${nameFold} ${foldText(summary)}`,
      });
    }
    lists.push({
      id: view.registryId,
      name,
      type,
      state: 'ready',
      readAt: view.offline === true && view.saved !== undefined ? view.saved.checkedAt : new Date(now()).toISOString(),
      ...(view.offline === true ? { note: PHONE_COPY_NOTE } : cut ? { note: LIVE_CUT_NOTE } : {}),
    });
  }
  return { lists, rows };
}

/**
 * The first look, from this device alone: the rows of every saved copy a member may still see. It reads nothing from any
 * publisher or machine, never throws, and carries no list lines (the live read that follows says what each list is).
 */
export async function readSaved(members: SharedPort, { now }: Pick<LiveOptions, 'now'>): Promise<LiveRead> {
  const listed = await members.list().catch(() => []);
  const reads = await Promise.all(
    listed.slice(0, LIVE_MAX_PUBLISHERS).map(async subscription => {
      if (isRefused(subscription)) return { lists: [], rows: [] };
      const saved = await members.savedBrowse(subscription).catch(() => undefined);
      if (saved?.kind !== 'ok') return { lists: [], rows: [] };
      return await readViews(
        subscription,
        plainLine(subscription.ownLabel, 80) ?? 'A joined registry',
        saved.value.registries,
        now,
      );
    }),
  );
  return capLive({ rows: reads.flatMap(read => read.rows), lists: [] });
}

/** Keeps the page inside its overall bounds, whatever the registries together sent. */
function capLive(read: LiveRead): LiveRead {
  let bytes = 0;
  const rows: LiveRow[] = [];
  const cut = new Set<string>();
  const seen = new Set<string>();
  for (const row of read.rows) {
    if (seen.has(row.item.id)) continue;
    seen.add(row.item.id);
    bytes += byteLength(row.item.name, row.item.summary, row.item.version);
    if (rows.length >= LIVE_MAX_ROWS || bytes > LIVE_MAX_BYTES) cut.add(row.item.list.id);
    else rows.push(row);
  }
  // The note goes on every list that lost rows, and on no other.
  const lists = read.lists
    .filter((list, index, all) => all.findIndex(one => one.id === list.id) === index)
    .slice(0, REGISTRY_FIND_MAX_LISTS)
    .map(list => (cut.has(list.id) && list.note === undefined ? { ...list, note: LIVE_CUT_NOTE } : list));
  return { rows, lists };
}

// ── Searching them: the index's own rules ───────────────────────────────────────────────────────

/** The three ways a name can match, best first; with nothing typed there is one, holding everything. */
type Tier = 0 | 1 | 2;

interface Searchable {
  readonly nameFold: string;
  readonly sort: string;
  readonly haystack: string;
}

/** Which tier `q` (folded) matches a row in, or undefined when it does not. */
function tierOf(q: string, row: Searchable): Tier | undefined {
  if (q === '') return 0;
  if (row.nameFold === q || row.sort === q) return 0;
  if (row.sort.startsWith(q)) return 1;
  return q.split(' ').every(word => row.haystack.includes(word)) ? 2 : undefined;
}

/** Where a row falls: downloaded first, then exact name, starts-with, text; inside each, by short name then id. */
interface Position {
  readonly group: number;
  readonly tier: number;
  readonly sort: string;
  readonly id: string;
}

const comparePositions = (a: Position, b: Position): number =>
  a.group - b.group ||
  a.tier - b.tier ||
  (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The position of a row the machine's index answered, worked out from the row itself. */
function positionOfItem(item: RegistryFindItem, q: string): Position {
  const nameFold = foldText(item.name);
  const searchable: Searchable = {
    nameFold,
    sort: shortName(nameFold),
    haystack: item.summary === undefined ? nameFold : `${nameFold} ${foldText(item.summary)}`,
  };
  return { group: item.installed ? 0 : 1, tier: tierOf(q, searchable) ?? 2, sort: searchable.sort, id: item.id };
}

const positionOfLive = (row: LiveRow, tier: number): Position => ({ group: 1, tier, sort: row.sort, id: row.item.id });

/** One row of the page: the item, and what opens it when it was read over a membership and not by the machine. */
export interface MergedRow {
  readonly item: RegistryFindItem;
  readonly live?: LiveTarget;
  readonly phone?: LiveRow['phone'];
}

/** Whether a live row passes the filters (a downloaded item is the machine's own, never a live-only one). */
function liveRowsFor(live: readonly LiveRow[], filter: FindFilter): readonly { row: LiveRow; tier: number }[] {
  if (filter.downloaded) return [];
  const q = foldQuery(filter.q);
  const found: { row: LiveRow; tier: number }[] = [];
  for (const row of live) {
    if (filter.kind !== 'all' && row.item.kind !== filter.kind) continue;
    if (filter.list !== 'all' && row.item.list.id !== filter.list) continue;
    const tier = tierOf(q, row);
    if (tier !== undefined) found.push({ row, tier });
  }
  return found.sort((a, b) => comparePositions(positionOfLive(a.row, a.tier), positionOfLive(b.row, b.tier)));
}

const mergedLive = (row: LiveRow): MergedRow => ({
  item: row.item,
  live: row.target,
  ...(row.phone === undefined ? {} : { phone: row.phone }),
});

/**
 * The machine's pages with the live rows between them, in the index's own order. A live row the machine already has is
 * shown once (the machine's row wins). While more of the machine's pages wait, a live row that would sort AFTER the last
 * row shown waits too, so a page arriving never puts a row above one already read.
 */
export function mergeFind(
  index: readonly RegistryFindItem[],
  more: boolean,
  live: readonly LiveRow[],
  filter: FindFilter,
): readonly MergedRow[] {
  const q = foldQuery(filter.q);
  const have = new Set(index.map(item => item.id));
  const last = index.at(-1);
  const bound = more && last !== undefined ? positionOfItem(last, q) : undefined;
  const extra = liveRowsFor(live, filter).filter(
    ({ row, tier }) =>
      !have.has(row.item.id) && (bound === undefined || comparePositions(positionOfLive(row, tier), bound) <= 0),
  );
  if (extra.length === 0) return index.map(item => ({ item }));
  const merged: MergedRow[] = [];
  let next = 0;
  for (const item of index) {
    const at = positionOfItem(item, q);
    while (next < extra.length) {
      const candidate = extra[next];
      if (candidate === undefined || comparePositions(positionOfLive(candidate.row, candidate.tier), at) > 0) break;
      merged.push(mergedLive(candidate.row));
      next += 1;
    }
    merged.push({ item });
  }
  for (; next < extra.length; next += 1) {
    const candidate = extra[next];
    if (candidate !== undefined) merged.push(mergedLive(candidate.row));
  }
  return merged;
}

/**
 * The chips and the quiet lines, from the machine's lists and the live ones. A live registry the machine does not list is a
 * chip of its own; a live list that is late, failed or has a note of its own is a line, whatever the machine says.
 */
export function mergeLists(
  machine: readonly RegistryFindList[],
  live: readonly RegistryFindList[],
): { readonly chips: readonly RegistryFindList[]; readonly lines: readonly RegistryFindList[] } {
  const known = new Set(machine.map(list => list.id));
  const chips = [
    ...machine,
    ...live.filter(list => list.state === 'ready' && !known.has(list.id) && !list.id.startsWith('member:')),
  ];
  const lines = [...machine, ...live.filter(list => list.state !== 'ready' || list.note !== undefined)];
  return { chips: chips.slice(0, REGISTRY_FIND_MAX_LISTS), lines };
}
