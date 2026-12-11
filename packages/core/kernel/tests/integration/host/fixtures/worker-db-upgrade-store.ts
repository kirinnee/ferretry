/** The def a plugin ships twice: format 1 (before) and format 2 (one step: two added columns and a backfill). */
import { defineState } from '../../../../contract/index.ts';

export const UPGRADE_SCHEMA: readonly string[] = ['CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT NOT NULL)'];
export const UPGRADE_ADD: readonly string[] = [
  'ALTER TABLE cards ADD COLUMN done INTEGER',
  'ALTER TABLE cards ADD COLUMN touched INTEGER NOT NULL DEFAULT 0',
];
export const UPGRADE_SQL =
  'UPDATE cards SET done = 1, touched = touched + 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid';

export const UpgradeStoreV1 = defineState({ name: 'wdbu', path: 'wdbu.sqlite', store: 'sqlite', format: 1 });
export const upgradeStoreV2 = (batch: number) =>
  defineState({
    name: 'wdbu',
    path: 'wdbu.sqlite',
    store: 'sqlite',
    format: 2,
    upgrade: { from: 1, add: UPGRADE_ADD, backfill: { sql: UPGRADE_SQL, batch } },
  });

/** A format-2 def whose backfill fails on its second row (`id = 1` collides): every batch throws. */
export const upgradeStoreFailing = () =>
  defineState({
    name: 'wdbu',
    path: 'wdbu.sqlite',
    store: 'sqlite',
    format: 2,
    upgrade: {
      from: 1,
      add: UPGRADE_ADD,
      backfill: {
        sql: UPGRADE_SQL.replace('done = 1, touched = touched + 1', 'done = 1, id = 1'),
        batch: 500,
      },
    },
  });
