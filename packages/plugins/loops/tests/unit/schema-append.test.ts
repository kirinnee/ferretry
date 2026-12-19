/**
 * The Loops schema list is APPEND-ONLY (kernel `worker-db/schema.ts`): a file an earlier release built opens with the new list
 * only if the new list is the old one with CREATEs added at the END. The owner's preview is never wiped, so a statement inserted
 * mid-list (or an ALTER) would make every existing `loops.sqlite` `damaged`. This test opens a file built from the list the base
 * shipped, through the kernel's own `openSchema`, which the in-memory double (it builds every list fresh) can never prove.
 */
import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { StoreDamagedError } from '@ferretry/kernel/worker-db';
import {
  installSchema,
  openSchema,
  runTailStep,
  schemaHash,
  tailPending,
} from '../../../../core/kernel/worker-db/ops.ts';
import { LOOPS_SCHEMA } from '../../daemon/lib/schema.ts';

/** The list the base (`rebuild/5.0-after`) shipped: its length, and its hash as pinned there. */
const BASE = { length: 52, hash: 'e00febb7eb8f08e4fb6196525e63f36b3dbbbd6cb922a8a4418765406e344c49' };
const baseList = LOOPS_SCHEMA.slice(0, BASE.length);

function memory(): SqliteHandle {
  const database = new Database(':memory:');
  return {
    query: <Row>(sql: string, params: readonly unknown[] = []) =>
      database.query(sql).all(...(params as never[])) as Row[],
    run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
    transaction: fn => database.transaction(fn)(),
    close: () => database.close(),
  };
}
const tables = (db: SqliteHandle): string[] =>
  db
    .query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .map(row => row.name);

describe('the Loops schema list only grows at its end', () => {
  test('the base list is a prefix of this one, byte for byte (nothing edited, reordered or inserted)', () => {
    expect(baseList).toHaveLength(BASE.length);
    expect(schemaHash(baseList)).toBe(BASE.hash);
    expect(LOOPS_SCHEMA.length).toBeGreaterThan(BASE.length);
  });

  test('a file built from the base list opens with this one: the new table is built, nothing is damaged, rows are kept', () => {
    const db = memory();
    installSchema(db, baseList, 'loops.sqlite');
    expect(tables(db)).not.toContain('round_run_pauses');
    db.run(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at) VALUES ('F1','p','l','active',NULL,'{}',1,NULL)",
    );
    const opened = openSchema(db, LOOPS_SCHEMA, 'loops.sqlite');
    expect(tailPending(opened.tail)).toBe(true);
    while (tailPending(opened.tail)) runTailStep(db, opened.tail);
    expect(tables(db)).toContain('round_run_pauses');
    expect(db.query<{ task: string }>('SELECT task FROM round_runs').map(row => row.task)).toEqual(['F1']);
    // and it opens again with nothing left to build
    expect(tailPending(openSchema(db, LOOPS_SCHEMA, 'loops.sqlite').tail)).toBe(false);
  });

  test('a list with an ALTER inserted before the old tail (the round-1 shape) is damaged, never opened', () => {
    const db = memory();
    installSchema(db, baseList, 'loops.sqlite');
    const inserted = [
      ...baseList.slice(0, 49),
      "ALTER TABLE round_runs ADD COLUMN pause TEXT NOT NULL DEFAULT 'none'",
      ...baseList.slice(49),
    ];
    expect(() => openSchema(db, inserted, 'loops.sqlite')).toThrow(StoreDamagedError);
  });
});
