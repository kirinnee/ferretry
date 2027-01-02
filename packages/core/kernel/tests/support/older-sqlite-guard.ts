/**
 * EVERY STATEMENT A TEST SENDS IS PREPARED ON AN OLDER SQLITE TOO.
 *
 * On macOS bun takes the system's own SQLite, older than the one it brings on Linux, where the tests run. A statement only the newer one reads is refused
 * there, whole, with every write it stands in. So each statement this process sends is prepared once more on a real SQLite {@link OLDER_SQLITE}, over the
 * tables of the database it was sent to, and a test that sends one the older cannot read fails with that SQLite's own words.
 *
 * Preloaded by the unit and the integration tier. The devshell names the older SQLite (`FY_OLDER_SQLITE`, nix/packages.nix); in CI a missing one is an
 * error, never a skip, and elsewhere each run says so once. A daemon a test starts is a process of its own and is not seen here.
 */
import { Database } from 'bun:sqlite';
import { afterAll } from 'bun:test';
import { join } from 'node:path';

/** Older than the one Bun brings on Linux, and it refuses what the SQLite of macOS 15 and 26 refused: a name of the outer query in an inner ORDER BY. */
export const OLDER_SQLITE = '3.43.2';

interface OlderDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): { finalize(): void };
}
interface Older {
  readonly version: { readonly libVersion: string };
  readonly oo1: { readonly DB: new (name: string) => OlderDatabase };
}

const real = Database.prototype;
const own = { query: real.query, prepare: real.prepare, run: real.run, exec: real.exec };

async function load(): Promise<Older | undefined> {
  const folder = process.env.FY_OLDER_SQLITE;
  if (folder === undefined || folder === '') {
    const missing = 'FY_OLDER_SQLITE names no older SQLite: run the tests in the devshell';
    if (process.env.CI === 'true') throw new Error(missing);
    console.error(`${missing}. No statement of this run is tried on an older one, and a Mac may refuse it.`);
    return undefined;
  }
  const { default: start } = (await import(join(folder, 'sqlite3-node.mjs'))) as {
    default: (options: object) => Promise<Older>;
  };
  const older = await start({
    print: () => undefined,
    printErr: () => undefined,
    locateFile: (file: string) => join(folder, file),
  });
  if (older.version.libVersion !== OLDER_SQLITE)
    throw new Error(`the older SQLite is ${older.version.libVersion}, and the tests want ${OLDER_SQLITE}`);
  return older;
}
const older = await load();
/**
 * The end of a run. In CI one line says which SQLite it was and how much it read, so that nobody has to believe it. A refusal that nobody took
 * ({@link takeRefused}) is red here: a program that catches the error of its store would else leave its row green.
 */
if (older !== undefined)
  afterAll(() => {
    if (process.env.CI === 'true' && fine.size + refused.size > 0)
      console.log(
        `SQLite ${older.version.libVersion} prepared ${fine.size} different statements of these tests, and refused ${refused.size} that the newer one reads`,
      );
    const unheard = takeRefused();
    if (unheard.length > 0)
      throw new Error(
        `SQLite ${OLDER_SQLITE} refused ${unheard.length} statement(s) of these tests, as on a Mac:\n${unheard.slice(0, 5).join('\n\n')}`,
      );
  });

const READS_OR_WRITES = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH)\b/iu;
const fine = new Set<string>();
const refused = new Set<string>();
const databases = new Map<string, OlderDatabase>();

/** What it refused and the newer one reads, since this was last asked: a row that sends such a one on purpose takes it. */
export const takeRefused = (): readonly string[] => {
  const all = [...refused];
  refused.clear();
  return all;
};
/** How many different statements the older SQLite has prepared in this process. */
export const preparedOnOlder = (): number => fine.size;

/** An empty database of the older SQLite with the tables of this one. */
function twin(sqlite: Older, database: Database): OlderDatabase {
  // A virtual table makes its helper tables itself, so those are not made here ('shadow').
  const made = own.prepare
    .call(
      database,
      `SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite@_%' ESCAPE '@'
       AND name NOT IN (SELECT name FROM pragma_table_list WHERE type = 'shadow') ORDER BY rowid`,
    )
    .all() as readonly { readonly sql: string }[];
  const wanted = made.map(({ sql }) => sql);
  const key = wanted.join(';\n');
  let held = databases.get(key);
  if (held === undefined) {
    held = new sqlite.oo1.DB(':memory:');
    for (const sql of wanted) held.exec(sql);
    databases.set(key, held);
  }
  return held;
}

function readHere(database: Database, sql: string): boolean {
  try {
    own.prepare.call(database, sql).finalize();
    return true;
  } catch {
    return false;
  }
}

function check(database: Database, sql: unknown): void {
  if (
    older === undefined ||
    typeof sql !== 'string' ||
    fine.has(sql) ||
    !READS_OR_WRITES.test(sql) ||
    /\bsqlite_/iu.test(sql)
  )
    return;
  try {
    twin(older, database).prepare(sql).finalize();
  } catch (error) {
    // What the newer one refuses too is no matter of its age: the test hears that from its own SQLite.
    if (!readHere(database, sql)) return;
    refused.add(sql);
    throw new Error(`SQLite ${OLDER_SQLITE}, as old as the one of macOS, cannot read this: ${String(error)}\n${sql}`);
  }
  fine.add(sql);
}

for (const verb of ['query', 'prepare', 'run', 'exec'] as const) {
  const before = own[verb] as (this: Database, sql: string, ...rest: unknown[]) => unknown;
  Object.defineProperty(real, verb, {
    configurable: true,
    writable: true,
    value(this: Database, sql: string, ...rest: unknown[]) {
      check(this, sql);
      return before.call(this, sql, ...rest);
    },
  });
}
