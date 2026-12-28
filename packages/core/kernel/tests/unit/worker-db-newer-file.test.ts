import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { defineState, NEWER_FILE_WORDS } from '../../contract/index.ts';
import { StoreDamagedError } from '../../host/state/errors.ts';
import { nodeSqliteFiles, openSqlite } from '../../host/state/sqlite-store.ts';
import { installSchema } from '../../worker-db/ops.ts';

/** A file another version wrote is refused at open and never changed: the same bytes, mode and neighbours, and the same rows. */
describe('a file another version wrote is left exactly as it was', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });
  const def = defineState({ name: 'newerfile', path: 'newerfile.sqlite', store: 'sqlite', format: 1 });
  const older = ['CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT NOT NULL)'];
  const newer = [...older, 'CREATE TABLE loops_extra (id TEXT PRIMARY KEY)'];

  /** What a person could tell apart: the folder's names, the file's size, mtime, mode and bytes, its -wal, and every row of every table. */
  const look = (home: string, path: string) => {
    const raw = new Database(path, { readonly: true });
    const tables = (
      raw.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]
    ).map(table => table.name);
    const rows = Object.fromEntries(tables.map(name => [name, raw.query(`SELECT * FROM "${name}"`).all()]));
    raw.close();
    const sha = (file: string): string | null =>
      existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
    const size = (file: string): number | null => (existsSync(file) ? statSync(file).size : null);
    return {
      names: readdirSync(home).sort(),
      mode: statSync(path).mode & 0o777,
      // The file: bytes, size AND mtime. The -wal: bytes and size only (an empty -wal gets its mtime touched whenever SQLite opens
      // a connection in WAL mode, with nothing written to it).
      file: { size: size(path), mtimeMs: statSync(path).mtimeMs, bytes: sha(path) },
      wal: { size: size(`${path}-wal`), bytes: sha(`${path}-wal`) },
      rows,
    };
  };

  test('opening it with the older list refuses it, and nothing about the file changes', () => {
    const home = mkdtempSync(`${tmpdir()}/fy-newer-file-`);
    homes.push(home);
    const path = `${home}/newerfile.sqlite`;
    const first = openSqlite(def, path, 'newerfile.sqlite', nodeSqliteFiles, 'worker');
    installSchema(first, newer, 'newerfile.sqlite');
    first.run("INSERT INTO cards (id, title) VALUES ('a', 'kept')");
    first.close();
    const before = look(home, path);
    expect(before.rows.cards).toEqual([{ id: 'a', title: 'kept' }]);

    const second = openSqlite(def, path, 'newerfile.sqlite', nodeSqliteFiles, 'worker');
    let damage: StoreDamagedError['damage'] | undefined;
    try {
      installSchema(second, older, 'newerfile.sqlite');
    } catch (error) {
      if (error instanceof StoreDamagedError) damage = error.damage;
    } finally {
      second.close(); // what the worker's release does after a refused open
    }
    expect(damage?.sentence).toBe(NEWER_FILE_WORDS);

    expect(look(home, path)).toEqual(before);
  });
});
