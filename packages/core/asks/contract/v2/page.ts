import { clipAtWord } from '../snapshot/agenda-task.ts';
import { z } from 'zod';
import { AskQueryError } from './api.ts';
import { type AnswerId, type AskAnswerV2, answerCursor, compareAnswers, parseAnswerCursor } from './answers.ts';
import {
  ASK_ROW_MAX_BYTES,
  ASK_SORTS,
  type AskCursor,
  type AskFindParsed,
  type AskFindQuery,
  AskFindQuerySchema,
  type AskRow,
  decodeCursor,
  encodeCursor,
  FIND_DEFAULT_LIMIT,
  FIND_MAX_LIMIT,
  FIND_MAX_PAGE_BYTES,
  type Page,
  queryHash,
} from './find.ts';
import { ASK_KINDS, ASK_STATES } from './input.ts';

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));
const idNumber = (id: string): number => Number(id.slice(1));

/** Parses a Find query; a mistake teaches (F11): the 400 names the valid values. */
export function parseFindQuery(query: AskFindQuery): AskFindParsed {
  const parsed = AskFindQuerySchema.safeParse(query);
  if (parsed.success) return parsed.data;
  const path = parsed.error.issues[0]?.path.join('.') ?? '';
  const valid = path.startsWith('type')
    ? ` (types: ${ASK_KINDS.join(', ')})`
    : path.startsWith('state')
      ? ` (states: ${ASK_STATES.join(', ')})`
      : path === 'sort'
        ? ` (sorts: ${ASK_SORTS.join(', ')})`
        : '';
  throw new AskQueryError(`${parsed.error.issues[0]?.message ?? 'bad query'}${valid}`);
}

/** Under this many characters a summary says nothing any more: it is left out instead. */
const MIN_SUMMARY = 20;

/** A row that fits its 512 B: the summary shrinks first, then the title, each at a word and ending in `…`; nothing else is ever cut. */
export function fitRow(row: AskRow): AskRow {
  let fitted = row;
  while (bytes(fitted) > ASK_ROW_MAX_BYTES && fitted.summary !== undefined) {
    const room = fitted.summary.length - 40;
    const next = room < MIN_SUMMARY ? '' : clipAtWord(fitted.summary, room);
    const { summary: _drop, ...rest } = fitted;
    fitted = next === '' ? rest : { ...rest, summary: next };
  }
  while (bytes(fitted) > ASK_ROW_MAX_BYTES && fitted.title.length > 20)
    fitted = { ...fitted, title: clipAtWord(fitted.title, fitted.title.length - 20) };
  return fitted;
}

/**
 * The ferrets whose board an ask is on: the one that raised it, the one it is about, and the one in whose chat it stands (an ask with none is on no
 * ferret's board). The one rule of "this ferret's asks" for a list scope and for a reader that groups asks by ferret.
 */
export const ferretsOfAsk = ({ from, about, chat }: Pick<AskRow, 'from' | 'about' | 'chat'>): readonly string[] => [
  ...new Set([from, about.kind === 'ferret' ? about.ref : undefined, chat].filter(ferret => ferret !== undefined)),
];

/**
 * An ITEM a part of the program raised, the yes to a plan say. It is about its ferret, so that ferret's list and chat have it; but it is the owner's, not
 * the ferret's: it made its own buzz, it stays open when the ferret is stopped or its list is cleared, and what is pressed on it is no word to the ferret.
 */
export const isProgramsItem = (row: Pick<AskRow, 'raisedBy' | 'type'>): boolean =>
  row.raisedBy === 'daemon' && row.type === 'agenda';

const inScope = (row: AskRow, scope: string | undefined): boolean => {
  if (scope === undefined || scope === 'machine') return true;
  if (scope === 'machine-own') return row.about.kind === 'machine' && row.from === undefined;
  if (scope === 'me') return row.state === 'open' && row.waiting === 'owner';
  // (`waiting: 'snoozed'` is not the owner's turn, so a snoozed ask is never "me".)
  const [kind, ref] = [scope.slice(0, scope.indexOf(':')), scope.slice(scope.indexOf(':') + 1)];
  if (kind === 'ferret') return ferretsOfAsk(row).includes(ref);
  return row.about.kind === kind && 'ref' in row.about && row.about.ref === ref;
};

const matches = (row: AskRow, search: string | undefined): boolean => {
  if (search === undefined) return true;
  const ref = /^[\^!]?(A[1-9][0-9]*)$/u.exec(search.trim())?.[1];
  if (ref !== undefined) return row.id === ref;
  const needle = search.toLowerCase();
  return `${row.title} ${row.summary ?? ''}`.toLowerCase().includes(needle);
};

/** Newest first by `at`, ties by id; `-urgency` ranks by urgency, then newest. The id is the unique tiebreak (F3). */
function compare(
  a: Pick<AskRow, 'at' | 'urgency' | 'id'>,
  b: Pick<AskRow, 'at' | 'urgency' | 'id'>,
  sort: string,
): number {
  const byAt = a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
  const byId = idNumber(a.id) - idNumber(b.id);
  if (sort === 'at') return byAt || byId;
  if (sort === '-urgency') return b.urgency - a.urgency || -byAt || -byId;
  return -byAt || -byId;
}

const keyOf = (row: AskRow): string => `${row.urgency}|${row.at}`;
const fromKey = (cursor: AskCursor): Pick<AskRow, 'at' | 'urgency' | 'id'> => {
  const [urgency = '0', ...at] = String(cursor.k).split('|');
  return { urgency: Number(urgency), at: at.join('|'), id: cursor.id as AskRow['id'] };
};

/**
 * Find over rows already in memory: filter, sort, keyset page. The pure half of Find that the bridge and the stub store
 * share; A2's sqlite does the same with a WHERE and a LIMIT. `since` answers `reset` (no change log here), which F8 says
 * a caller meets by re-reading page one.
 */
export function findRows(
  rows: readonly AskRow[],
  input: AskFindQuery,
  meta: { readonly version: number; readonly now: string },
): Page<AskRow> {
  const query = parseFindQuery(input);
  const hash = queryHash(query);
  let after: Pick<AskRow, 'at' | 'urgency' | 'id'> | undefined;
  if (query.cursor !== undefined) {
    const cursor = decodeCursor(query.cursor, hash);
    if (cursor === undefined) throw new AskQueryError('that cursor is not from this query: re-read the first page');
    after = fromKey(cursor);
  }
  const states = new Set(query.state ?? ['open']);
  const types = query.type === undefined ? undefined : new Set(query.type);
  const wanted = rows
    .filter(
      row =>
        states.has(row.state) &&
        (types === undefined || types.has(row.type)) &&
        inScope(row, query.in) &&
        (query.requests === undefined || (query.requests === 'only') === (row.request !== undefined)) &&
        (query.reply === undefined || row.reply !== undefined) &&
        matches(row, query.search),
    )
    .sort((a, b) => compare(a, b, query.sort));
  const rest = after === undefined ? wanted : wanted.filter(row => compare(row, after, query.sort) > 0);
  let page = rest.slice(0, query.limit).map(fitRow);
  while (page.length > 1 && bytes(page) > FIND_MAX_PAGE_BYTES) page = page.slice(0, -1);
  const last = page.at(-1);
  const more = last !== undefined && rest.length > page.length;
  return {
    v: 1,
    entity: 'ask',
    rows: page,
    next: more ? encodeCursor({ h: hash, k: keyOf(last), id: last.id }) : null,
    version: meta.version,
    indexedAt: meta.now,
    ...(query.since === undefined ? {} : { reset: true as const }),
  };
}

export const offsetOf = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0;
  try {
    const parsed = z
      .number()
      .int()
      .nonnegative()
      .parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    return parsed;
  } catch {
    throw new AskQueryError('that cursor is not from this read: re-read the first page');
  }
};

/** One page of a short, ordered list (a child page, an answers read) by offset: `limit` defaults to 50, caps at 200. */
export function slicePage<Row>(
  rows: readonly Row[],
  query: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
  meta: { readonly entity: string; readonly version: number; readonly now: string },
): Page<Row> {
  const limit = Math.min(query.limit ?? FIND_DEFAULT_LIMIT, FIND_MAX_LIMIT);
  if (!Number.isInteger(limit) || limit < 1) throw new AskQueryError('limit is 1 to 200');
  const from = offsetOf(query.cursor);
  const page = rows.slice(from, from + limit);
  const more = from + page.length < rows.length;
  return {
    v: 1,
    entity: meta.entity,
    rows: page,
    next: more ? Buffer.from(JSON.stringify(from + page.length)).toString('base64url') : null,
    version: meta.version,
    indexedAt: meta.now,
  };
}

/**
 * One page of answers, oldest first by `(sequence, answerId)`, strictly after the `after` cursor. `next` is the cursor of the
 * page's last answer when more follow; a consumer that has read to the end keeps `answerCursor(last)` for its next read.
 */
export function answersPage(
  all: readonly AskAnswerV2[],
  after: string | undefined,
  meta: { readonly version: number; readonly now: string },
  limit = FIND_DEFAULT_LIMIT,
): Page<AskAnswerV2> {
  const position = after === undefined ? undefined : parseAnswerCursor(after);
  if (after !== undefined && position === undefined) throw new AskQueryError('that cursor is not from answers');
  const sorted = [...all].sort(compareAnswers);
  const rest =
    position === undefined
      ? sorted
      : sorted.filter(
          answer =>
            compareAnswers(answer, { sequence: position.sequence, answerId: position.answerId as AnswerId }) > 0,
        );
  const rows = rest.slice(0, Math.min(limit, FIND_MAX_LIMIT));
  const last = rows.at(-1);
  return {
    v: 1,
    entity: 'ask.answers',
    rows,
    next: last !== undefined && rest.length > rows.length ? answerCursor(last) : null,
    version: meta.version,
    indexedAt: meta.now,
  };
}

/** The cursor of the next offset page (the inverse of {@link offsetOf}). */
export const encodeOffset = (offset: number): string => Buffer.from(JSON.stringify(offset)).toString('base64url');
