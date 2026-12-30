/**
 * The rows that prove the TOOL a tidy-up proves "nothing of the owner's is lost" with (`tests/support/owner-words/`): the made-up store,
 * its dump of every table, the comparison in words and `ownersWordsKept`. Each case a tidy-up could get wrong is taken out of a real dump
 * here — one answer removed, one text cut by a character, one link dropped, one tab lost, one state changed — and must be found and named;
 * a dump that did not change says nothing; a table the tool has never seen is in the dump.
 */
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { compareDumps, ownersWords, ownersWordsKept, say } from '../../support/owner-words/compare.ts';
import { type Dump, type TableDump, dumpDatabase } from '../../support/owner-words/dump.ts';
import { type OwnerWordsWorld, ownerWordsWorld } from '../../support/owner-words/store.ts';

let world: OwnerWordsWorld;
let dump: Dump;

beforeAll(async () => {
  world = await ownerWordsWorld();
  dump = await world.dump();
}, 120_000);
afterAll(async () => await world?.dispose());

// ─── editing a dump, as a faulty tidy-up would edit a store ─────────────────────────────────────────────────────

const clone = (from: Dump): Dump => structuredClone(from);
const table = (from: Dump, store: string, name: string): TableDump => {
  const found = from[store]?.[name];
  if (found === undefined) throw new Error(`the dump has no ${store}.${name}`);
  return found;
};
/** The rows of a table whose cells match. */
const rowsWhere = (
  from: Dump,
  store: string,
  name: string,
  match: (cells: Record<string, unknown>) => boolean,
): string[] =>
  Object.entries(table(from, store, name).rows)
    .filter(([, cells]) => match(cells))
    .map(([key]) => key);
const removeRows = (from: Dump, store: string, name: string, keys: readonly string[]): Dump => {
  const next = clone(from);
  const rows = table(next, store, name).rows as Record<string, unknown>;
  for (const key of keys) delete rows[key];
  return next;
};
const setCell = (from: Dump, store: string, name: string, row: string, column: string, value: string): Dump => {
  const next = clone(from);
  (table(next, store, name).rows[row] as Record<string, unknown>)[column] = value;
  return next;
};
const only = (rows: readonly string[]): string => {
  if (rows.length !== 1) throw new Error(`wanted one row, found ${String(rows.length)}`);
  return rows[0] as string;
};

const ANSWER = 'High, but only if the stools fit.';
const PR = 'https://github.com/example/kitchen/pull/101';

describe('the made-up store', () => {
  test('names what it made, and every shape is in the dump', () => {
    const { ids } = world;
    for (const id of [...Object.values(ids.topics), ...Object.values(ids.items), ...Object.values(ids.tasks)])
      expect(id).toMatch(/^[A-Z][0-9]+$/u);
    // An item from before topics stands on its own id; the others stand on the topic they name.
    const objects = table(dump, 'asks', 'ask_objects').rows;
    const number = (id: string): string => id.slice(1);
    expect(objects[number(ids.items.beforeTopicsAnswered)]?.topic_id).toBe(
      Number(number(ids.items.beforeTopicsAnswered)),
    );
    expect(objects[number(ids.items.answeredChoice)]?.topic_id).toBe(Number(number(ids.topics.kitchen)));
    // The tabs of the owner's topic hold 400,000 characters together; an ask holds a 200,000-character tab and a 64,000-character context.
    const garden = JSON.parse(String(objects[number(ids.topics.garden)]?.body_json)) as {
      tabs: { body: string }[];
      pinned: unknown[];
      autonomy: string;
    };
    expect(garden.tabs.reduce((sum, tab) => sum + tab.body.length, 0)).toBe(400_000);
    expect(garden.pinned).toHaveLength(2);
    expect(garden.autonomy).toBe('own');
    expect(table(dump, 'asks', 'ask_tabs').rows[`${number(ids.items.big)}|Survey`]?.body).toHaveLength(200_000);
    expect(String(table(dump, 'asks', 'asks').rows[number(ids.items.big)]?.context)).toHaveLength(64_000);
    // Answered rounds, a form's values, a Request and the owner's lines are stored.
    expect(Object.keys(table(dump, 'asks', 'ask_requests').rows)).toContain(number(ids.items.request));
    expect(rowsWhere(dump, 'asks', 'ask_messages', cells => cells.who === 'host').length).toBeGreaterThanOrEqual(2);
    expect(
      rowsWhere(dump, 'asks', 'ask_acts', cells => String(cells.answer_json).includes('about two metres')),
    ).toHaveLength(1);
    // Two projects, parts, waits, links, a note, a dropped and a done task.
    const tasks = Object.values(table(dump, 'board', 'tasks').rows);
    expect(new Set(tasks.map(row => row.project)).size).toBe(2);
    expect(tasks.filter(row => row.dropped === 1)).toHaveLength(1);
    expect(tasks.find(row => row.id === ids.tasks.part)?.parent).toBe(ids.tasks.lead);
    const kinds = new Set(Object.values(table(dump, 'board', 'card_links').rows).map(row => row.kind));
    for (const kind of ['pr', 'branch', 'commit', 'doc', 'depends']) expect(kinds).toContain(kind);
  });

  test('the dump holds every table the file lists, never a list typed here', async () => {
    const files = await world.files();
    for (const store of ['asks', 'board'] as const) {
      const path = files[store];
      const db = new Database(path, { readonly: true });
      const listed = db
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map(row => row.name);
      db.close();
      expect(Object.keys(dump[store] ?? {})).toEqual(listed);
    }
    expect(Object.keys(dump.board ?? {})).toContain('card_events');
    expect(Object.keys(dump.board ?? {})).toContain('tasks_fts_ids');
  });

  test('a table it has never seen is in the dump, and the comparison names it', async () => {
    const home = await mkdtemp(`${tmpdir()}/fy-dump-later-`);
    try {
      const copy = `${home}/copy.sqlite`;
      const source = new Database(world.asks.rig.path, { readonly: true });
      source.run('VACUUM INTO ?', [copy]);
      source.close();
      const grown = new Database(copy);
      grown.run('CREATE TABLE later_table (id INTEGER PRIMARY KEY, words TEXT NOT NULL)');
      grown.run("INSERT INTO later_table (id, words) VALUES (1, 'a table a later change adds')");
      grown.close();
      const after: Dump = { ...dump, asks: dumpDatabase(copy) };
      expect(table(after, 'asks', 'later_table').rows['1']?.words).toBe('a table a later change adds');
      expect(say(dump, after)).toContain('table asks.later_table is new (it holds 1 rows)');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('a table that cannot be read stops the dump, by name; a derived one stays in it, marked', async () => {
    const home = await mkdtemp(`${tmpdir()}/fy-dump-broken-`);
    try {
      const copy = `${home}/copy.sqlite`;
      const source = new Database(world.asks.rig.path, { readonly: true });
      source.run('VACUUM INTO ?', [copy]);
      source.close();
      const grown = new Database(copy);
      // abs() of the smallest integer overflows, so reading this row fails: a copy cut short reads the same way.
      grown.run('CREATE TABLE broken_words (a INTEGER)');
      grown.run('INSERT INTO broken_words (a) VALUES (-9223372036854775808)');
      // The column is added to the stored definition after the row stands, so only a READ of the row fails.
      grown.run('PRAGMA writable_schema = ON');
      grown.run(
        "UPDATE sqlite_master SET sql = 'CREATE TABLE broken_words (a INTEGER, b INTEGER AS (abs(a)))' WHERE name = 'broken_words'",
      );
      grown.close();
      expect(() => dumpDatabase(copy)).toThrow('the table broken_words could not be read');
      // A virtual table of a module nobody knows is derived: it stays in the dump, marked.
      const cleaned = new Database(copy);
      cleaned.run('DROP TABLE broken_words');
      cleaned.run('PRAGMA writable_schema = ON');
      cleaned.run(
        "INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('table', 'unknown_index', 'unknown_index', 0, 'CREATE VIRTUAL TABLE unknown_index USING nosuchmodule(words)')",
      );
      cleaned.close();
      const dumped = dumpDatabase(copy);
      expect(dumped.unknown_index?.derived).toBe(true);
      expect(dumped.unknown_index?.unreadable).toContain('nosuchmodule');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("the owner's words, answers, links, tabs and pinned words are all found in it", () => {
    const found = new Map(ownersWords(dump).map(word => [word.text, word.kind]));
    expect(found.get(ANSWER)).toBe('answer');
    expect(found.get('Measured twice, honestly.')).toBe('answer');
    expect(found.get('about two metres')).toBe('answer');
    expect(found.get('Hold on, I will look at the room tonight.')).toBe('answer');
    expect(found.get('One more thing: keep the old tap.')).toBe('words');
    expect(found.get('And please keep the window frames white.')).toBe('words');
    expect(found.get('Please build the island counter, with room for two stools.')).toBe('words');
    expect(found.get('Oak, with a rounded edge.')).toBe('words');
    expect(found.get(PR)).toBe('link');
    expect(found.get('feature/island-counter')).toBe('link');
    expect(found.get('Keep the beds facing south')).toBe('pinned');
    expect(found.get('Six doors, twelve hinges, one made-up handle.\n')).toBe('tab');
  });
});

describe('the comparison and the check', () => {
  test('nothing changed: nothing is said, nothing is missing', async () => {
    expect(say(dump, clone(dump))).toBe('');
    expect(compareDumps(dump, clone(dump))).toEqual([]);
    expect(ownersWordsKept(dump, clone(dump))).toEqual([]);
    // A second dump of the live stores keeps every word, and the rows the owner's words stand in are the same.
    const again = await world.dump();
    expect(ownersWordsKept(dump, again)).toEqual([]);
    const words = (from: Dump): string =>
      JSON.stringify(['ask_acts', 'ask_tabs', 'ask_messages'].map(name => table(from, 'asks', name).rows));
    expect(words(again)).toBe(words(dump));
  });

  test('one answer removed is found and named', () => {
    const acts = rowsWhere(dump, 'asks', 'ask_acts', cells => String(cells.answer_json).includes(ANSWER));
    const after = removeRows(dump, 'asks', 'ask_acts', [only(acts)]);
    const missing = ownersWordsKept(dump, after);
    expect(missing.map(each => each.text)).toContain(ANSWER);
    expect(missing.find(each => each.text === ANSWER)?.kind).toBe('answer');
    expect(missing.find(each => each.text === ANSWER)?.says).toContain('High, but only if the stools fit.');
    expect(say(dump, after)).toContain(`asks.ask_acts row ${only(acts)} is gone`);
  });

  test('one text cut by a character is found and named, with both lengths', () => {
    const rows = rowsWhere(dump, 'asks', 'ask_tabs', cells => cells.tab === 'Survey');
    const row = only(rows);
    const whole = String(table(dump, 'asks', 'ask_tabs').rows[row]?.body);
    const after = setCell(dump, 'asks', 'ask_tabs', row, 'body', whole.slice(0, -1));
    const missing = ownersWordsKept(dump, after);
    expect(missing.find(each => each.kind === 'tab' && each.text === whole)).toBeDefined();
    const said = say(dump, after);
    expect(said).toContain(`asks.ask_tabs row ${row} changed in body`);
    expect(said).toContain('(200000 characters) became');
    expect(said).toContain('(199999 characters)');
  });

  test('one link dropped is found and named', () => {
    const rows = rowsWhere(dump, 'board', 'card_links', cells => cells.kind === 'pr' && cells.ref === PR);
    const after = removeRows(dump, 'board', 'card_links', [only(rows)]);
    const missing = ownersWordsKept(dump, after);
    expect(missing.map(each => each.text)).toEqual([PR]);
    expect(missing[0]?.kind).toBe('link');
    expect(missing[0]?.after).toBeLessThan(missing[0]?.before ?? 0);
    expect(say(dump, after)).toContain(`board.card_links row ${only(rows)} is gone`);
  });

  test("one tab lost is found and named, an item's own tab and a topic's", () => {
    const rows = rowsWhere(dump, 'asks', 'ask_tabs', cells => cells.tab === 'Parts list');
    const lostItemTab = removeRows(dump, 'asks', 'ask_tabs', [only(rows)]);
    expect(ownersWordsKept(dump, lostItemTab).map(each => each.kind)).toContain('tab');
    // A topic's tab lives inside its document: cut the history tab out of the owner's topic.
    const row = world.ids.topics.garden.slice(1);
    const body = JSON.parse(String(table(dump, 'asks', 'ask_objects').rows[row]?.body_json)) as {
      tabs: { id: string }[];
    };
    const without = { ...body, tabs: body.tabs.filter(each => each.id !== 'history') };
    const lostTopicTab = setCell(dump, 'asks', 'ask_objects', row, 'body_json', JSON.stringify(without));
    const missing = ownersWordsKept(dump, lostTopicTab);
    expect(missing.some(each => each.kind === 'tab' && each.text.startsWith('history line 000001'))).toBe(true);
  });

  test('one state changed is found and named, and it is no loss of words', () => {
    const row = world.ids.items.open.slice(1);
    const after = setCell(dump, 'asks', 'asks', row, 'state', 'archived');
    expect(compareDumps(dump, after)).toEqual([
      { kind: 'changed', store: 'asks', table: 'asks', row, column: 'state', before: 'open', after: 'archived' },
    ]);
    expect(say(dump, after)).toBe(
      `asks.asks row ${row} changed in state: "open" (4 characters) became "archived" (8 characters)`,
    );
    expect(ownersWordsKept(dump, after)).toEqual([]);
  });

  test('a word that stands in another row now is kept; one that stood twice and stands once is named', () => {
    // Moved: the tab's whole text now stands inside a longer text of another row (what a merge does).
    const rows = rowsWhere(dump, 'asks', 'ask_tabs', cells => cells.tab === 'Sketch');
    const row = only(rows);
    const tab = String(table(dump, 'asks', 'ask_tabs').rows[row]?.body);
    const into = world.ids.items.open.slice(1);
    const joined = String(table(dump, 'asks', 'asks').rows[into]?.context ?? '');
    const moved = setCell(
      removeRows(dump, 'asks', 'ask_tabs', [row]),
      'asks',
      'asks',
      into,
      'context',
      `${joined}\nJoined from elsewhere:\n${tab}`,
    );
    expect(ownersWordsKept(dump, moved).filter(each => each.text === tab)).toEqual([]);
    // One more copy is kept. One copy fewer than before is named, with both counts.
    const doubled = setCell(dump, 'asks', 'asks', into, 'context', `${joined}\n${tab}`);
    expect(ownersWordsKept(dump, doubled)).toEqual([]);
    const twice = ownersWordsKept(doubled, dump);
    expect(twice.map(each => each.text)).toEqual([tab]);
    expect(twice[0]?.before).toBe((twice[0]?.after ?? 0) + 1);
  });
});
