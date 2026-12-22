import { Database } from 'bun:sqlite';
import { COMMAND_COST_RULES_VERSION } from '../../../daemon/lib/context/command-cost.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { openAnalyticsIndexStore } from '../../../daemon/adapters/analytics/sqlite-analytics-store.ts';
import { storedSession } from '../../support/analytics-fixtures.ts';
import { CommandCostFiller } from '../../../daemon/lib/analytics/command-costs.ts';
import { costOf, groupRow } from '../../support/command-cost-fixtures.ts';

/**
 * What each session's commands cost, in the real SQLite file: it comes back as written, goes with its session, and was added
 * without moving the index version, so a file from before it keeps every row it had.
 */

const directories = new Set<string>();
const databases = new Set<Database>();
afterEach(async () => {
  for (const database of databases) database.close();
  databases.clear();
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
  directories.clear();
});

const handleOver = (database: Database): SqliteHandle => ({
  query: <Row>(sql: string, params: readonly unknown[] = []) =>
    database.query(sql).all(...(params as never[])) as Row[],
  run: (sql, params = []) => ({ changes: database.query(sql).run(...(params as never[])).changes }),
  transaction: fn => database.transaction(fn)(),
  close: () => database.close(),
});

async function open(file?: string) {
  const path = file ?? join(await mkdtemp(join(tmpdir(), 'ferretry-command-costs-')), 'analytics.sqlite');
  directories.add(join(path, '..'));
  const database = new Database(path, { create: true, strict: true });
  databases.add(database);
  return { path, database, ...openAnalyticsIndexStore(handleOver(database)) };
}

const READ_AT = '2026-12-20T10:00:00.000Z';
const cost = costOf(
  [
    groupRow('test', { usdFirst: 10, usdCarried: 30, why: 'one request had no price', unpricedRequests: 1 }),
    groupRow('git', { usdFirst: null, usdCarried: null, endUnknown: 2 }),
  ],
  60,
  { why: 'a floor' },
);
const sessionOf = (id: string, finishedAt = '2026-08-01T01:00:00.000Z') =>
  storedSession({ raw: { ...storedSession().raw, id }, finishedAt });
const entry = (session: string, finishedAt = '2026-08-01T01:00:00.000Z') => ({
  session,
  finishedAt,
  readAt: READ_AT,
  rulesVersion: COMMAND_COST_RULES_VERSION,
  pricedWith: 'prices-1',
  cost,
});

describe('the command tables of the analytics index', () => {
  test('a session with no command but a floor is marked as one to read again when the price list moves', async () => {
    const { store, commands } = await open();
    store.upsert([sessionOf('floor'), sessionOf('clean')]);

    commands.writeCommandCosts([
      { ...entry('floor'), cost: costOf([], 0, { why: 'cut' }) },
      { ...entry('clean'), cost: costOf([], 0) },
    ]);

    const markers = commands.commandMarkers();
    expect([markers.get('floor')?.unpriced, markers.get('clean')?.unpriced]).toEqual([true, false]);
  });

  test('an answer comes back as it was written, nulls and reasons included, and an unread session is not served', async () => {
    const { store, commands } = await open();
    store.upsert([sessionOf('a'), sessionOf('b')]);

    commands.writeCommandCosts([
      entry('a'),
      {
        session: 'b',
        finishedAt: '2026-08-01T01:00:00.000Z',
        readAt: READ_AT,
        rulesVersion: COMMAND_COST_RULES_VERSION,
        pricedWith: 'prices-1',
        cost: undefined,
      },
    ]);

    expect(commands.commandCosts(['a', 'b', 'nobody'], COMMAND_COST_RULES_VERSION).get('a')).toEqual(cost);
    expect([...commands.commandCosts(['a', 'b', 'nobody'], COMMAND_COST_RULES_VERSION).keys()]).toEqual(['a']);
    expect([...commands.commandMarkers()]).toEqual([
      [
        'a',
        {
          state: 'counted',
          readAt: READ_AT,
          rulesVersion: COMMAND_COST_RULES_VERSION,
          pricedWith: 'prices-1',
          unpriced: true,
        },
      ],
      [
        'b',
        {
          state: 'unread',
          readAt: READ_AT,
          rulesVersion: COMMAND_COST_RULES_VERSION,
          pricedWith: 'prices-1',
          unpriced: false,
        },
      ],
    ]);
    expect(
      commands
        .commandSessions()
        .map(session => session.id)
        .sort(),
    ).toEqual(['a', 'b']);
  });

  test('is removed with its session: forgotten, rebuilt, or ended again — and kept when the same ending is written again', async () => {
    const { store, commands } = await open();
    store.upsert([sessionOf('a'), sessionOf('b'), sessionOf('c')]);
    commands.writeCommandCosts([entry('a'), entry('b'), entry('c')]);

    store.forget(['a']);
    store.upsert([sessionOf('b')]);
    expect([...commands.commandCosts(['a', 'b', 'c'], COMMAND_COST_RULES_VERSION).keys()]).toEqual(['b', 'c']);

    store.upsert([sessionOf('c', '2026-08-03T00:00:00.000Z')]);
    expect([...commands.commandCosts(['a', 'b', 'c'], COMMAND_COST_RULES_VERSION).keys()]).toEqual(['b']);

    store.drop();
    expect(commands.commandCosts(['a', 'b', 'c'], COMMAND_COST_RULES_VERSION).size).toBe(0);
    expect(commands.commandMarkers().size).toBe(0);
  });

  test('an answer read for an ending the session no longer has, or for a session already forgotten, is not kept', async () => {
    const { store, commands } = await open();
    store.upsert([sessionOf('revived', '2026-08-03T00:00:00.000Z'), sessionOf('gone')]);
    store.forget(['gone']);

    // A read that started before the session ended again, or before it was forgotten, lands afterwards.
    commands.writeCommandCosts([entry('revived', '2026-08-01T01:00:00.000Z'), entry('gone')]);

    expect(commands.commandMarkers().size).toBe(0);
    expect(commands.commandCosts(['revived', 'gone'], COMMAND_COST_RULES_VERSION).size).toBe(0);
  });

  test('a stored answer that no longer reads as the contract says is not served', async () => {
    const { store, commands, database } = await open();
    store.upsert([sessionOf('a')]);
    commands.writeCommandCosts([entry('a')]);

    database.run("UPDATE analytics_command_groups SET runs = -1 WHERE grp = 'git'");

    expect(commands.commandCosts(['a'], COMMAND_COST_RULES_VERSION).size).toBe(0);
  });

  test('an index from before the tables keeps every row and is not asked to rebuild', async () => {
    const first = await open();
    first.store.upsert([sessionOf('a')]);
    first.database.run('DROP TABLE analytics_command_groups');
    first.database.run('DROP TABLE analytics_command_sessions');
    first.database.close();
    databases.delete(first.database);

    const again = await open(first.path);

    expect(again.rebuildRequired).toBe(false);
    expect(again.store.row('a')?.raw.id).toBe('a');
    again.commands.writeCommandCosts([entry('a')]);
    expect(again.commands.commandCosts(['a'], COMMAND_COST_RULES_VERSION).size).toBe(1);
  });

  test('answers only what was made under the counting rules asked for, and a table from before the version, or before the price columns, reads as version 0 with none', async () => {
    const first = await open();
    first.store.upsert([sessionOf('a'), sessionOf('b')]);
    first.commands.writeCommandCosts([entry('a'), { ...entry('b'), rulesVersion: COMMAND_COST_RULES_VERSION + 1 }]);
    expect([...first.commands.commandCosts(['a', 'b'], COMMAND_COST_RULES_VERSION).keys()]).toEqual(['a']);
    first.database.run('ALTER TABLE analytics_command_sessions DROP COLUMN rules_version');
    first.database.run('ALTER TABLE analytics_command_sessions DROP COLUMN priced_with');
    first.database.run('ALTER TABLE analytics_command_sessions DROP COLUMN unpriced');
    first.database.close();
    databases.delete(first.database);

    const again = await open(first.path);

    expect(again.rebuildRequired).toBe(false);
    expect([...again.commands.commandMarkers().values()].map(marker => marker.rulesVersion)).toEqual([0, 0]);
    expect(again.commands.commandCosts(['a', 'b'], COMMAND_COST_RULES_VERSION).size).toBe(0);
    // the columns added later come back too, empty: a marker with no price list is read again by the filler
    expect([...again.commands.commandMarkers().values()].map(marker => [marker.pricedWith, marker.unpriced])).toEqual([
      ['', false],
      ['', false],
    ]);
  });

  test('the filler goes on after a restart: what the first run stored is not read again, what it left is', async () => {
    const first = await open();
    const finished = new Date(Date.now() - 3_600_000).toISOString();
    const ids = Array.from({ length: 12 }, (_, index) => `s${index}`);
    first.store.upsert(ids.map(id => sessionOf(id, finished)));
    const asked: string[] = [];
    const source = {
      read: async (id: string) => {
        asked.push(id);
        return { kind: 'whole' as const, cost };
      },
    };
    const parts = (commands: typeof first.commands) => ({
      store: commands,
      source,
      clock: { nowMs: () => Date.now() },
      yieldToLoop: async () => {},
    });

    await new CommandCostFiller(parts(first.commands)).pass({ idle: true });
    expect(asked).toHaveLength(8);
    first.database.close();
    databases.delete(first.database);

    const again = await open(first.path);
    const summary = await new CommandCostFiller(parts(again.commands)).pass({ idle: true });

    expect(summary).toMatchObject({ counted: 4, due: 0 });
    expect(asked).toHaveLength(12);
    expect(new Set(asked).size).toBe(12);
    expect(again.commands.commandCosts(ids, COMMAND_COST_RULES_VERSION).size).toBe(12);
  });

  test('lists and answers many sessions, past the size of one page and of one statement', async () => {
    const { store, commands } = await open();
    const ids = Array.from({ length: 900 }, (_, index) => `s${index}`);
    store.upsert(ids.map(id => sessionOf(id)));
    commands.writeCommandCosts(ids.map(id => entry(id)));

    expect(commands.commandCosts(ids, COMMAND_COST_RULES_VERSION).size).toBe(900);
    expect([commands.commandSessions().length, commands.commandMarkers().size]).toEqual([900, 900]);
  });
});
