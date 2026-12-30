/**
 * THE COMPARISON, in words, and the one check on top of it. A short answer (yes, a name of one word) can be hidden by the same word in a new row: a tidy-up test uses the long made-up answers of the store to be sure.
 *
 * `compareDumps(before, after)` names what is GONE, what is NEW and what CHANGED (table, row, column, the start of both texts and
 * their lengths); `say` turns that into lines, and says nothing at all when nothing differs.
 *
 * `ownersWordsKept(before, after)` is the proof every tidy-up carries: each text the owner wrote, each answer, link, tab and pinned
 * word that stands in `before` is still somewhere in `after`, WHOLE, in whichever row it now stands (a merge moves words into a tab
 * of another row). It counts: a text that stood twice before and once after is named, one that stands in one more place is kept.
 *
 * What counts as the owner's, per table (a table not named here holds none of it; the lists are the rules of this file):
 *   asks.ask_acts.answer_json, asks.answer_json      every text, choice and form value of an answer (not its effect, id or time)
 *   asks.ask_objects.body_json                       a topic's tab bodies and pinned words; an agenda's round replies and links
 *   asks.ask_tabs.body                               an item's own tab
 *   asks.ask_messages.text                           a line the owner wrote (who: host, owner, admin-cli or a device)
 *   asks.asks title, why, context, recommendation    an item the owner raised themself (raised_by: human)
 *   board.tasks.body                                 the ask of a task the owner gave, the owner's clarifications, every link
 *   board.card_links (pr, branch, commit, doc)       the links as the board looks tasks up by them
 *   board.card_events                                a note or reason of the owner (who: owner)
 * The tables of the full-text index and the kernel's own logs (`requests`, `outbox`, `changes`) are never counted on either side:
 * they hold copies, and a copy that outlived its word would hide the loss.
 */
import type { Cell, Dump, StoreDump, TableDump } from './dump.ts';

export interface Difference {
  readonly kind: 'table-gone' | 'table-new' | 'row-gone' | 'row-new' | 'changed';
  readonly store: string;
  readonly table: string;
  readonly row?: string;
  readonly column?: string;
  readonly before?: Cell;
  readonly after?: Cell;
}

export interface CompareOptions {
  /** Columns that move on their own (a clock, a counter): `(store, table, column)`. */
  readonly ignore?: (store: string, table: string, column: string) => boolean;
}

/** The start of a text, on one line. */
const startOf = (cell: Cell | undefined, length = 60): string => {
  if (cell === null || cell === undefined) return 'nothing';
  const text = String(cell).replaceAll(/\s+/gu, ' ');
  return `"${text.length > length ? `${text.slice(0, length)}…` : text}"`;
};
const lengthOf = (cell: Cell | undefined): string =>
  cell === null || cell === undefined ? '0 characters' : `${String(String(cell).length)} characters`;

/** The longest text of a row: what says best what the row holds. */
const longest = (row: Readonly<Record<string, Cell>>): { column: string; cell: Cell } | undefined =>
  Object.entries(row)
    .filter(([, cell]) => typeof cell === 'string')
    .map(([column, cell]) => ({ column, cell }))
    .sort((left, right) => String(right.cell).length - String(left.cell).length)[0];

/** What differs between two dumps, in store, table and row order. Nothing differs: an empty list. */
export function compareDumps(before: Dump, after: Dump, options: CompareOptions = {}): readonly Difference[] {
  const ignore = options.ignore ?? (() => false);
  const found: Difference[] = [];
  const stores = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const store of stores) {
    const was: StoreDump = before[store] ?? {};
    const is: StoreDump = after[store] ?? {};
    for (const table of [...new Set([...Object.keys(was), ...Object.keys(is)])].sort()) {
      const old = was[table] as TableDump | undefined;
      const next = is[table] as TableDump | undefined;
      if (old === undefined) {
        found.push({ kind: 'table-new', store, table });
        continue;
      }
      if (next === undefined) {
        found.push({ kind: 'table-gone', store, table });
        continue;
      }
      const keys = [...new Set([...Object.keys(old.rows), ...Object.keys(next.rows)])].sort();
      for (const row of keys) {
        const left = old.rows[row];
        const right = next.rows[row];
        if (left === undefined) found.push({ kind: 'row-new', store, table, row });
        else if (right === undefined) found.push({ kind: 'row-gone', store, table, row });
        else
          for (const column of [...new Set([...Object.keys(left), ...Object.keys(right)])]) {
            if (ignore(store, table, column) || left[column] === right[column]) continue;
            found.push({
              kind: 'changed',
              store,
              table,
              row,
              column,
              before: left[column] ?? null,
              after: right[column] ?? null,
            });
          }
      }
    }
  }
  return found;
}

/** One line for a difference. `dumps` lets a gone or new row say what it held. */
function describe(difference: Difference, dumps: { readonly before: Dump; readonly after: Dump }): string {
  const { kind, store, table, row, column } = difference;
  const where = `${store}.${table}${row === undefined ? '' : ` row ${row}`}`;
  const held = (dump: Dump): string => {
    const cells = row === undefined ? undefined : dump[store]?.[table]?.rows[row];
    const text = cells === undefined ? undefined : longest(cells);
    return text === undefined ? '' : `: ${text.column} ${startOf(text.cell)} (${lengthOf(text.cell)})`;
  };
  switch (kind) {
    case 'table-gone':
      return `table ${store}.${table} is gone (it held ${String(Object.keys(dumps.before[store]?.[table]?.rows ?? {}).length)} rows)`;
    case 'table-new':
      return `table ${store}.${table} is new (it holds ${String(Object.keys(dumps.after[store]?.[table]?.rows ?? {}).length)} rows)`;
    case 'row-gone':
      return `${where} is gone${held(dumps.before)}`;
    case 'row-new':
      return `${where} is new${held(dumps.after)}`;
    case 'changed':
      return `${where} changed in ${column ?? '?'}: ${startOf(difference.before)} (${lengthOf(difference.before)}) became ${startOf(difference.after)} (${lengthOf(difference.after)})`;
  }
}

/** The lines of `compareDumps`, one per difference; an empty string when nothing differs. */
export function say(before: Dump, after: Dump, options: CompareOptions = {}): string {
  return compareDumps(before, after, options)
    .map(difference => describe(difference, { before, after }))
    .join('\n');
}

// ─── the owner's words ───────────────────────────────────────────────────────────────────────────────────────────

type WordKind = 'answer' | 'words' | 'link' | 'tab' | 'pinned';

export interface Missing {
  readonly kind: WordKind;
  readonly text: string;
  /** Where the first copy stood before: `store.table row <key> <column>`. */
  readonly source: string;
  readonly before: number;
  readonly after: number;
  readonly says: string;
}

interface Word {
  readonly kind: WordKind;
  readonly text: string;
  readonly source: string;
  /** A short token (a task number) is only looked for in this table: it stands, as a key, in a hundred other rows. */
  readonly inTable?: string;
}

const NOT_WORDS = new Set(['effect', 'type', 'kind', 'by', 'at', 'id', 'answerId', 'version', 'etag', 'fromBefore']);
const OWNER_WHO = /^(host|owner|admin-cli|device:.*)$/u;
const KERNEL_LOGS = new Set(['requests', 'outbox', 'changes']);

const parsed = (cell: Cell | undefined): unknown => {
  if (typeof cell !== 'string' || !/^\s*[{[]/u.test(cell)) return undefined;
  try {
    return JSON.parse(cell) as unknown;
  } catch {
    return undefined;
  }
};

/** Every string leaf of a JSON value, with the key it hangs under (an array's strings hang under the array's key). */
function leaves(value: unknown, key = ''): { key: string; text: string }[] {
  if (typeof value === 'string') return [{ key, text: value }];
  if (Array.isArray(value)) return value.flatMap(item => leaves(item, key));
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).flatMap(([name, item]) => leaves(item, name));
  return [];
}

const answerLeaves = (value: unknown): string[] =>
  leaves(value)
    .filter(leaf => !NOT_WORDS.has(leaf.key) && leaf.text !== '')
    .map(leaf => leaf.text);

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Every text of the owner's that a dump holds, one entry per place it stands. */
export function ownersWords(dump: Dump): readonly Word[] {
  const words: Word[] = [];
  for (const [store, tables] of Object.entries(dump))
    for (const [table, content] of Object.entries(tables)) {
      for (const [row, cells] of Object.entries(content.rows)) {
        const at = (column: string): string => `${store}.${table} row ${row} ${column}`;
        const add = (kind: WordKind, text: unknown, column: string, inTable?: string): void => {
          if (typeof text === 'string' && text !== '')
            words.push({ kind, text, source: at(column), ...(inTable === undefined ? {} : { inTable }) });
        };
        const answer = (value: unknown, column: string): void => {
          for (const text of answerLeaves(value)) add('answer', text, column);
        };
        if (store === 'asks') {
          if (table === 'ask_acts') answer(parsed(cells.answer_json), 'answer_json');
          if (table === 'asks') {
            answer(parsed(cells.answer_json), 'answer_json');
            if (cells.raised_by === 'human')
              for (const column of ['title', 'why', 'context', 'recommendation']) add('words', cells[column], column);
          }
          if (table === 'ask_tabs') add('tab', cells.body, 'body');
          if (table === 'ask_messages' && typeof cells.who === 'string' && OWNER_WHO.test(cells.who))
            add('words', cells.text, 'text');
          if (table === 'ask_objects') {
            const body = record(parsed(cells.body_json));
            for (const tab of list(body.tabs)) add('tab', record(tab).body, 'body_json tabs');
            for (const pin of list(body.pinned)) add('pinned', record(pin).text, 'body_json pinned');
            for (const round of list(body.rounds)) answer(record(round).reply, 'body_json rounds reply');
            const links = record(body.links);
            for (const name of ['tasks', 'artifacts'])
              for (const link of list(links[name])) add('link', link, `body_json links.${name}`, 'ask_objects');
          }
        }
        if (store === 'board') {
          if (table === 'tasks') {
            const body = record(parsed(cells.body));
            const ask = record(body.ask);
            if (ask.source === 'owner') add('words', ask.text, 'body ask');
            for (const clarified of list(body.clarifications))
              if (record(clarified).source === 'owner') add('words', record(clarified).text, 'body clarifications');
            const links = record(body.links);
            for (const pr of list(links.prs)) add('link', record(pr).url, 'body links.prs');
            add('link', links.branch, 'body links.branch');
            for (const name of ['commits', 'docs'])
              for (const link of list(links[name])) add('link', link, `body links.${name}`);
          }
          if (table === 'card_links' && ['pr', 'branch', 'commit', 'doc'].includes(String(cells.kind)))
            add('link', cells.ref, 'ref');
          if (table === 'card_events' && cells.who === 'owner') {
            const event = record(parsed(cells.data));
            add('words', event.text, 'data text');
            add('words', event.reason, 'data reason');
          }
        }
      }
    }
  return words;
}

/** The places in a dump where a text can stand: the plain cells and the string leaves of the JSON cells. */
function atomsOf(dump: Dump): readonly Atom[] {
  const atoms: Atom[] = [];
  for (const tables of Object.values(dump))
    for (const [table, content] of Object.entries(tables)) {
      if (content.derived || KERNEL_LOGS.has(table)) continue;
      for (const cells of Object.values(content.rows))
        for (const cell of Object.values(cells)) {
          if (typeof cell !== 'string') continue;
          const json = parsed(cell);
          if (json === undefined) atoms.push({ table, text: cell });
          else for (const leaf of leaves(json)) atoms.push({ table, text: leaf.text });
        }
    }
  return atoms;
}

interface Atom {
  readonly table: string;
  readonly text: string;
}

/** A short plain token (a task number) counts only as a whole token: `F1` is not in `F12`. */
const isToken = (text: string): boolean => text.length <= 12 && /^[A-Za-z0-9]+$/u.test(text);

const occurrences = (atoms: readonly Atom[], text: string, inTable?: string): number => {
  const pattern = isToken(text) ? new RegExp(`(?<![A-Za-z0-9])${text}(?![A-Za-z0-9])`, 'gu') : undefined;
  return atoms.reduce((count, atom) => {
    if (inTable !== undefined && atom.table !== inTable) return count;
    if (pattern !== undefined) return count + (atom.text.match(pattern)?.length ?? 0);
    return count + (atom.text.includes(text) ? atom.text.split(text).length - 1 : 0);
  }, 0);
};

/**
 * Every text of the owner's in `before` that is not in `after` as often as it was: the answers, links, tabs, pinned words and
 * words of the owner. An empty list says nothing is missing.
 */
export function ownersWordsKept(before: Dump, after: Dump): readonly Missing[] {
  const first = new Map<string, Word>();
  for (const word of ownersWords(before)) {
    const key = `${word.inTable ?? ''}|${word.text}`;
    if (!first.has(key)) first.set(key, word);
  }
  const then = atomsOf(before);
  const now = atomsOf(after);
  const missing: Missing[] = [];
  for (const word of first.values()) {
    const { text } = word;
    const was = occurrences(then, text, word.inTable);
    const is = occurrences(now, text, word.inTable);
    if (is >= was) continue;
    missing.push({
      kind: word.kind,
      text,
      source: word.source,
      before: was,
      after: is,
      says: `${word.kind} ${startOf(text)} (${lengthOf(text)}, first at ${word.source}) stood ${String(was)} time${was === 1 ? '' : 's'} before and ${is === 0 ? 'is nowhere' : `${String(is)} after`}`,
    });
  }
  return missing;
}
