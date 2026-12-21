import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLocalWorkerDb } from '@ferretry/kernel/worker-db';
import { ASKS_SCHEMA } from '../../../../daemon/lib/store/schema.ts';
import { ASK_OBJECT_SEARCH_SCHEMA } from '../../../../daemon/lib/store/search-schema.ts';

const REQUESTS = ASKS_SCHEMA.findIndex(statement => statement.includes('CREATE TABLE ask_requests'));

test('the Request fields are a table of their own: everything from it on is a CREATE, never an ALTER of a released table', () => {
  expect(REQUESTS).toBeGreaterThan(0);
  for (const statement of ASKS_SCHEMA.slice(REQUESTS)) expect(statement).toMatch(/^\s*CREATE (TABLE|INDEX|TRIGGER) /u);
  // An existing file is opened by applying only the statements it lacks: the tail alone builds on a file that has the released prefix.
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA.slice(0, REQUESTS)) db.run(statement);
    for (const statement of ASKS_SCHEMA.slice(REQUESTS)) db.run(statement);
    const columns = db
      .query<{ name: string }, []>("SELECT name FROM pragma_table_info('ask_requests')")
      .all()
      .map(row => row.name);
    expect(columns).toEqual([
      'ask_id',
      'request_json',
      'place',
      'expires_at',
      'expired_at',
      'problem_key',
      'pushed_at',
    ]);
    const objects = db
      .query<{ name: string }, []>("SELECT name FROM pragma_table_info('ask_objects')")
      .all()
      .map(row => row.name);
    for (const column of ['request_json', 'place', 'expires_at', 'expired_at', 'problem_key', 'pushed_at'])
      expect(objects).not.toContain(column);
  } finally {
    db.close();
  }
});

/**
 * Train 13 merges E24 (the Requests table) BEFORE E22b (the search triggers), so the list a release shipped is always an exact PREFIX of the
 * next: a file the E24 release built opens, unchanged, with the list that has E22b's triggers after it.
 */
test('the list E24 shipped is an exact prefix of this one: its file opens with this list (E24, then E22b, then only later CREATEs)', async () => {
  const triggers = ASKS_SCHEMA.indexOf(ASK_OBJECT_SEARCH_SCHEMA[0] as string);
  expect(triggers).toBeGreaterThan(REQUESTS);
  expect(ASKS_SCHEMA.slice(triggers, triggers + ASK_OBJECT_SEARCH_SCHEMA.length)).toEqual([
    ...ASK_OBJECT_SEARCH_SCHEMA,
  ]);
  for (const later of ASKS_SCHEMA.slice(triggers + ASK_OBJECT_SEARCH_SCHEMA.length)) expect(later).toMatch(/^CREATE /u);
  const shipped = ASKS_SCHEMA.slice(0, triggers);
  const dir = mkdtempSync(join(tmpdir(), 'asks-e24-first-'));
  const file = join(dir, 'asks.sqlite');
  const clock = { nowMs: () => 1_000 };
  try {
    // the file the E24 release built (the list without E22b's triggers), closed …
    const first = openLocalWorkerDb({ file, schema: shipped, clock });
    if (!first.ok) throw new Error('the E24 list did not open');
    expect(
      await first.value.read(
        "SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'ask_object%'",
      ),
    ).toEqual({
      ok: true,
      value: [{ n: 0 }],
    });
    first.value.close();
    // … and opened again with THIS list: it must open, and the triggers E22b appends must now exist
    const second = openLocalWorkerDb({ file, schema: ASKS_SCHEMA, clock });
    if (!second.ok) throw new Error(`this list did not open the E24 file: ${JSON.stringify(second.error)}`);
    const made = await second.value.read("SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger'");
    expect(made.ok && (made.value as { n: number }[])[0]?.n).toBeGreaterThan(0);
    second.value.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
