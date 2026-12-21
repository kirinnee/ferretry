/**
 * THE SEARCH INDEX: one SQLite file (`find-index.sqlite`, a `sqlite-cache`), opened only by its own worker. Every row
 * can be read again from a list, so the file is never trusted: the kernel drops one it cannot open or of another format,
 * and {@link openFindStore} refuses one that fails SQLite's own check so that it is removed and built again.
 *
 * MEMORY is bounded: a small page cache, no mapping of the file, rows arriving and leaving in batches, and a search that
 * keeps only the page it answers.
 *
 * A LIST IS REPLACED, never edited: its new rows are written under a new generation while searches read the live
 * one, then the list's row moves to the new number in one statement. A generation is never used twice, so rows left
 * by a read that failed, or by a list that went away, can never turn up in a later copy.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { REGISTRY_FIND_MAX_LISTS, REGISTRY_FIND_NAME_MAX_LENGTH } from '../../../contract/find.ts';
import type {
  FindHit,
  FindIndexRow,
  FindListHead,
  FindPosition,
  FindRowFound,
  FindSearch,
  FindStore,
  FindStoredList,
} from '../../lib/find/port.ts';
import { fold } from '../../lib/find/text.ts';

/** Rows one {@link FindStore.sweep} removes: small enough that a search never waits noticeably behind it. */
const SWEEP_ROWS = 2_000;
/** The page cache, in KiB. */
const CACHE_KIB = 8_192;
/** The last code point, so `[q, q + END)` is every string that starts with `q`. */
const END = '\u{10FFFF}';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
     live INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0,
     failed INTEGER NOT NULL DEFAULT 0, read_at TEXT, note TEXT, publisher TEXT, display_id TEXT NOT NULL, pending_name TEXT, pending_type TEXT, pending_publisher TEXT)`,
  `CREATE TABLE IF NOT EXISTS items (list_id TEXT NOT NULL, generation INTEGER NOT NULL, item_id TEXT NOT NULL,
     kind TEXT NOT NULL, name TEXT NOT NULL, name_fold TEXT NOT NULL, sort TEXT NOT NULL, summary TEXT,
     haystack TEXT NOT NULL, version TEXT, screens INTEGER NOT NULL, match TEXT NOT NULL, key TEXT NOT NULL, private INTEGER NOT NULL)`,
  'CREATE UNIQUE INDEX IF NOT EXISTS items_list ON items (list_id, generation, item_id)',
  'CREATE INDEX IF NOT EXISTS items_list_sort ON items (list_id, generation, sort, item_id)',
  'CREATE INDEX IF NOT EXISTS items_sort ON items (sort, item_id)',
  'CREATE INDEX IF NOT EXISTS items_kind ON items (kind, sort, item_id)',
  'CREATE INDEX IF NOT EXISTS items_name ON items (name_fold)',
  'CREATE INDEX IF NOT EXISTS items_match ON items (match)',
  'CREATE INDEX IF NOT EXISTS items_id ON items (item_id)',
  'CREATE INDEX IF NOT EXISTS items_public_sort ON items (sort, item_id) WHERE private = 0',
  'CREATE INDEX IF NOT EXISTS items_public_name ON items (name_fold) WHERE private = 0',
  'CREATE INDEX IF NOT EXISTS items_public_text ON items (haystack) WHERE private = 0',
  'CREATE TABLE IF NOT EXISTS admitted (id TEXT PRIMARY KEY) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS installed (match TEXT PRIMARY KEY, version TEXT NOT NULL) WITHOUT ROWID',
];

/** The file failed SQLite's own check: remove it and build again. */
export class FindIndexDamaged extends Error {
  constructor() {
    super('the search index file is damaged');
    this.name = 'FindIndexDamaged';
  }
}

/** The part of a name after its last `/`: `com.mobbin/mobbin` is looked up as `mobbin`. */
const shortName = (folded: string): string =>
  (folded.slice(folded.lastIndexOf('/') + 1) || folded).slice(0, REGISTRY_FIND_NAME_MAX_LENGTH);

const itemId = (list: string, key: string): string =>
  `fit_${createHash('sha256').update(`${list}\0${key}`).digest('base64url').slice(0, 22)}`;

interface ItemRecord {
  readonly item_id: string;
  readonly kind: FindHit['kind'];
  readonly name: string;
  readonly summary: string | null;
  readonly version: string | null;
  readonly screens: number;
  readonly sort: string;
  readonly list_id: string;
  readonly list_name: string;
  readonly list_type: FindListHead['type'];
  readonly installed_version: string | null;
}

/** One stored row as a search, or a look by id, answers it. */
const hitOf = (row: ItemRecord, installed: boolean): FindRowFound['hit'] => ({
  id: row.item_id,
  kind: row.kind,
  name: row.name,
  ...(row.summary === null ? {} : { summary: row.summary }),
  ...(row.version === null ? {} : { version: row.version }),
  screens: row.screens === 1,
  list: { id: row.list_id, name: row.list_name, type: row.list_type },
  installed,
  ...(row.installed_version === null ? {} : { installedVersion: row.installed_version }),
});

interface ListRecord {
  readonly id: string;
  readonly name: string;
  readonly type: FindListHead['type'];
  readonly live: number;
  readonly failed: number;
  readonly read_at: string | null;
  readonly note: string | null;
}

/** The three ways a name can match, best first; with nothing typed there is one, holding everything. */
const TIERS = { exact: 0, prefix: 1, text: 2 } as const;

interface Where {
  readonly sql: string[];
  readonly params: unknown[];
  readonly empty?: boolean;
}

export function openFindStore(db: SqliteHandle): FindStore {
  const check = db.query<{ quick_check: string }>('PRAGMA quick_check(1)')[0]?.quick_check;
  if (check !== 'ok') throw new FindIndexDamaged();
  db.run(`PRAGMA cache_size = -${CACHE_KIB}`);
  db.run('PRAGMA mmap_size = 0');
  db.run('PRAGMA synchronous = NORMAL');
  db.transaction(() => {
    for (const statement of SCHEMA) db.run(statement);
    db.run("INSERT OR IGNORE INTO meta (k, v) VALUES ('epoch', ?)", [randomUUID()]);
  });
  const meta = (key: string): string | undefined =>
    db.query<{ v: string }>('SELECT v FROM meta WHERE k = ? LIMIT 1', [key])[0]?.v;
  const epoch = meta('epoch') as string;

  /** What narrows every tier: the filters and, past the first page, the keyset. */
  const narrowed = (search: FindSearch, after: FindPosition | undefined, byName: boolean): Where => {
    // An exact name is reached through the name indexes; `+` keeps a filter from luring the planner to walk a whole list.
    const hold = byName ? '+' : '';
    const where: Where = { sql: ['l.gone = 0'], params: [] };
    const add = (sql: string, ...params: unknown[]): void => {
      where.sql.push(sql);
      where.params.push(...params);
    };
    if (!search.includeYours) add("i.private = 0 AND l.type <> 'yours'");
    if (search.sources !== undefined)
      add("(l.type <> 'public' OR l.id IN (SELECT value FROM json_each(?)))", JSON.stringify(search.sources));
    if (search.kind !== undefined) add(`${hold}i.kind = ?`, search.kind);
    if (search.list !== undefined) {
      // A point for BOTH list and generation lets the list/sort index stop at the page.
      // Distinct hook/registry identities may share an outward id; retain every visible one.
      const heads = db.query<{ id: string; live: number }>(
        `SELECT id, live FROM lists WHERE display_id = ? AND gone = 0 AND (? OR type <> 'yours')
           AND (? IS NULL OR type <> 'public' OR id IN (SELECT value FROM json_each(?))) LIMIT ?`,
        [
          search.list,
          search.includeYours ? 1 : 0,
          search.sources === undefined ? null : JSON.stringify(search.sources),
          JSON.stringify(search.sources ?? []),
          REGISTRY_FIND_MAX_LISTS,
        ],
      );
      if (heads.length === 0) return { ...where, empty: true };
      add(
        `(${heads.map(() => `(${hold}i.list_id = ? AND ${hold}i.generation = ?)`).join(' OR ')})`,
        ...heads.flatMap(head => [head.id, head.live]),
      );
    }
    if (after !== undefined) add('(i.sort, i.item_id) > (?, ?)', after.sort, after.id);
    return where;
  };

  const tierRows = (
    search: FindSearch,
    group: number,
    tier: number,
    after: FindPosition | undefined,
    limit: number,
  ): readonly ItemRecord[] => {
    const { q } = search;
    const where = narrowed(search, after, q !== '' && tier === TIERS.exact);
    if (where.empty) return [];
    const add = (sql: string, ...params: unknown[]): void => {
      where.sql.push(sql);
      where.params.push(...params);
    };
    if (q !== '') {
      if (tier === TIERS.exact) add('(i.name_fold = ? OR i.sort = ?)', q, q);
      else {
        add('i.name_fold <> ? AND i.sort <> ?', q, q);
        if (tier === TIERS.prefix) add('i.sort >= ? AND i.sort < ?', q, q + END);
        else {
          add('NOT (i.sort >= ? AND i.sort < ?)', q, q + END);
          // Test text from the public-only index before fetching the rest of a non-matching row.
          for (const word of q.split(' ')) {
            where.sql.unshift('instr(i.haystack, ?) > 0');
            where.params.unshift(word);
          }
        }
      }
    }
    // Which index walks the rows. An exact or text match is few rows or a whole scan, sorted as it goes (`+` keeps the
    // planner off the sort index); the rest walk an index already in order and stop at the page.
    const scan = q !== '' && tier !== TIERS.prefix;
    const index =
      search.list !== undefined ? 'items_list_sort' : search.kind !== undefined ? 'items_kind' : 'items_sort';
    // Downloaded rows are few, so they are reached from the install records.
    const from =
      group === 0
        ? 'installed n CROSS JOIN items i INDEXED BY items_match ON i.match = n.match'
        : !search.includeYours
          ? `items i INDEXED BY ${q !== '' && tier === TIERS.exact ? 'items_public_name' : q !== '' && tier === TIERS.text ? 'items_public_text' : 'items_public_sort'}`
          : `items i${scan ? '' : ` INDEXED BY ${index}`}`;
    // Joined rows on this machine are projections of downloads, so removal hides them immediately.
    if (group === 1)
      where.sql.push("l.type <> 'joined' AND NOT EXISTS (SELECT 1 FROM installed n WHERE n.match = i.match)");
    const order = group === 0 || scan ? '+i.sort, +i.item_id' : 'i.sort, i.item_id';
    return db.query<ItemRecord>(
      `SELECT i.item_id, i.kind, i.name, i.summary, i.version, i.screens, i.sort, l.display_id AS list_id,
              l.name AS list_name, l.type AS list_type, ${group === 0 ? 'n.version' : 'NULL'} AS installed_version
         FROM ${from} CROSS JOIN lists l ON l.id = i.list_id AND l.live = i.generation
        WHERE ${where.sql.join(' AND ')}
        ORDER BY ${order} LIMIT ?`,
      [...where.params, limit],
    );
  };

  const lists = (includeYours: boolean, sources?: readonly string[]): readonly FindStoredList[] =>
    db
      .query<ListRecord>(
        `SELECT display_id AS id, name, type, live, failed, read_at, note FROM lists
          WHERE gone = 0 AND (? OR type <> 'yours')
            AND (? IS NULL OR type <> 'public' OR id IN (SELECT value FROM json_each(?)))
          ORDER BY type DESC, name, id LIMIT ?`,
        [
          includeYours ? 1 : 0,
          sources === undefined ? null : JSON.stringify(sources),
          JSON.stringify(sources ?? []),
          REGISTRY_FIND_MAX_LISTS,
        ],
      )
      .map(row => ({
        id: row.id,
        name: row.name,
        type: row.type,
        state: row.failed === 1 ? 'failed' : row.live === 0 ? 'reading' : 'ready',
        ...(row.read_at === null ? {} : { readAt: row.read_at }),
        ...(row.note === null ? {} : { note: row.note }),
      }));

  return {
    // read-scoped: none — a list's public text and the names this machine already publishes (registries refuse a written-out credential).
    search: search => {
      const { after } = search;
      if (after !== undefined && after.epoch !== epoch) return { stale: true };
      const hits: FindHit[] = [];
      // One row past the page says whether there is another.
      const wanted = search.limit + 1;
      const groups = search.installedOnly ? [0] : [0, 1];
      const tiers = search.q === '' ? [TIERS.exact] : [TIERS.exact, TIERS.prefix, TIERS.text];
      for (const group of groups) {
        for (const tier of tiers) {
          if (hits.length >= wanted) break;
          if (after !== undefined && (group < after.group || (group === after.group && tier < after.tier))) continue;
          const resume = after !== undefined && group === after.group && tier === after.tier ? after : undefined;
          for (const row of tierRows(search, group, tier, resume, wanted - hits.length))
            hits.push({ ...hitOf(row, group === 0), at: { group, tier, sort: row.sort, id: row.item_id } });
        }
      }
      return {
        stale: false,
        hits: hits.slice(0, search.limit),
        more: hits.length > search.limit,
        lists: lists(search.includeYours, search.sources),
        epoch,
        built: meta(search.includeYours ? 'built' : 'built-public') === '1',
      };
    },

    row: (id, includeYours = true, sources) => {
      const row = db.query<ItemRecord & { readonly key: string; readonly publisher: string | null }>(
        `SELECT i.item_id, i.kind, i.name, i.summary, i.version, i.screens, i.sort, l.display_id AS list_id, i.key,
                l.name AS list_name, l.type AS list_type, l.publisher, n.version AS installed_version
           FROM items i INDEXED BY items_id CROSS JOIN lists l ON l.id = i.list_id AND l.live = i.generation
           LEFT JOIN installed n ON n.match = i.match
          WHERE i.item_id = ? AND l.gone = 0 AND (? OR l.type <> 'yours')
            AND (l.type <> 'joined' OR n.match IS NOT NULL)
            AND (? IS NULL OR l.type <> 'public' OR l.id IN (SELECT value FROM json_each(?))) LIMIT 1`,
        [
          id,
          includeYours ? 1 : 0,
          sources === undefined ? null : JSON.stringify(sources),
          JSON.stringify(sources ?? []),
        ],
      )[0];
      if (row === undefined) return undefined;
      return {
        hit: hitOf(row, row.installed_version !== null),
        key: row.key,
        ...(row.publisher === null ? {} : { publisher: row.publisher }),
      };
    },

    begin: list =>
      db.transaction(() => {
        const id = list.source ?? list.id;
        if (
          meta('admission') !== undefined &&
          db.query('SELECT id FROM admitted WHERE id = ? LIMIT 1', [id]).length === 0
        )
          return 0;
        const generation = Number(meta('generation') ?? 0) + 1;
        db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('generation', ?)", [String(generation)]);
        db.run(
          `INSERT INTO lists (id, display_id, name, type, publisher, pending_name, pending_type, pending_publisher, next, pending)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET pending_name = excluded.pending_name, pending_type = excluded.pending_type,
             pending_publisher = excluded.pending_publisher, gone = 0,
             next = excluded.next, pending = excluded.pending`,
          [
            id,
            list.id,
            list.name,
            list.type,
            list.publisher ?? null,
            list.name,
            list.type,
            list.publisher ?? null,
            generation,
            generation,
          ],
        );
        return generation;
      }),

    add: (list, generation, rows) =>
      db.transaction(() => {
        const pending = db.query<{ type: string }>(
          'SELECT pending_type AS type FROM lists WHERE id = ? AND pending = ? AND gone = 0 LIMIT 1',
          [list, generation],
        )[0];
        if (pending !== undefined) for (const row of rows) add(list, generation, row, pending.type === 'yours');
      }),

    commit: (list, generation, readAt, note) => {
      // Only the newest copy may go live: one overtaken by a later `begin`, or by `retain`, changes nothing.
      db.run(
        `UPDATE lists SET live = ?, name = pending_name, type = pending_type, publisher = pending_publisher,
         failed = 0, read_at = ?, note = ? WHERE id = ? AND pending = ? AND gone = 0`,
        [generation, readAt, note ?? null, list, generation],
      );
    },

    fail: (list, note, generation) => {
      db.run('UPDATE lists SET failed = 1, pending = live, note = ? WHERE id = ? AND (? IS NULL OR pending = ?)', [
        note,
        list,
        generation ?? null,
        generation ?? null,
      ]);
    },

    retain: (keep, ownKnown = true) =>
      db.transaction(() => {
        db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('admission', '1')");
        db.run('DELETE FROM admitted');
        for (const id of keep.slice(0, REGISTRY_FIND_MAX_LISTS))
          db.run('INSERT OR IGNORE INTO admitted (id) VALUES (?)', [id]);
        db.run(
          "UPDATE lists SET gone = 1, live = 0, pending = 0, failed = 0 WHERE (? OR type = 'public') AND id NOT IN (SELECT id FROM admitted)",
          [ownKnown ? 1 : 0],
        );
      }),

    setInstalled: facts =>
      db.transaction(() => {
        db.run('DELETE FROM installed');
        for (const fact of facts)
          db.run('INSERT OR REPLACE INTO installed (match, version) VALUES (?, ?)', [fact.match, fact.version]);
      }),

    built: (includeYours = true) => {
      db.run("INSERT OR REPLACE INTO meta (k, v) VALUES (?, '1')", [includeYours ? 'built' : 'built-public']);
    },

    sweep: () => {
      const { changes } = db.run(
        `DELETE FROM items WHERE rowid IN (
           SELECT i.rowid FROM lists l CROSS JOIN items i INDEXED BY items_list
             ON i.list_id = l.id AND i.generation <> l.live AND i.generation <> l.pending
            LIMIT ${SWEEP_ROWS})`,
      );
      db.run('DELETE FROM lists WHERE gone = 1 AND NOT EXISTS (SELECT 1 FROM items WHERE list_id = lists.id)');
      return changes >= SWEEP_ROWS;
    },
  };

  function add(list: string, generation: number, row: FindIndexRow, privateList: boolean): void {
    const name = fold(row.name);
    db.run(
      `INSERT OR IGNORE INTO items
         (list_id, generation, item_id, kind, name, name_fold, sort, summary, haystack, version, screens, match, key, private)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        list,
        generation,
        itemId(list, row.key),
        row.kind,
        row.name,
        name,
        shortName(name),
        row.summary ?? null,
        row.summary === undefined ? name : `${name} ${fold(row.summary)}`,
        row.version ?? null,
        row.screens ? 1 : 0,
        row.match,
        row.key,
        privateList ? 1 : 0,
      ],
    );
  }
}
