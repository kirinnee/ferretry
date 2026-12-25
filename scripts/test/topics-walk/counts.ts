/**
 * COUNTS (geary, topics walk): what a home holds, read ONLY while no daemon runs on it, from a COPY of each sqlite file (the home is not
 * touched, not even a -shm file). Printed as one JSON object; walk1.ts puts one column per stop side by side.
 *
 *   bun scripts/test/topics-walk/counts.ts <fy-home> [label]
 *
 * Counted per table: rows, and a sha256 over every row in key order (so a rewritten row shows, not only a changed count). Not counted, because
 * the daemon sweeps them on its own: requests, outbox, changes, the search tables (names containing fts or search or index).
 * Asked list (CUT.md): asks per kind and state, ask_objects, ask_versions, ask_acts, ask_requests, raise_keys, ask_messages,
 * ask_topic_autonomy_answers, Board's tasks. And ONE hash over all topic bodies, and one over config/plugins.yaml.
 */
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const SWEPT = /^(requests|outbox|changes|sqlite_.*)$|fts|search|index/iu;
const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

const findDbs = (home: string): string[] => {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 3 || !existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (entry.name.endsWith('.sqlite')) found.push(path);
    }
  };
  walk(join(home, 'state'), 0);
  return found.sort();
};

const readCopy = <T>(path: string, use: (db: Database) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-counts-'));
  try {
    for (const suffix of ['', '-wal', '-shm'])
      if (existsSync(path + suffix)) copyFileSync(path + suffix, join(dir, `x.sqlite${suffix}`));
    const db = new Database(join(dir, 'x.sqlite'), { readonly: false });
    try {
      return use(db);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export interface Counts {
  readonly label: string;
  readonly values: Record<string, string | number>;
}

export const countHome = (home: string, label: string): Counts => {
  const values: Record<string, string | number> = {};
  for (const path of findDbs(home)) {
    const name = path.slice(join(home, 'state').length + 1).replace(/\.sqlite$/u, '');
    readCopy(path, db => {
      const tables = (
        db.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]
      )
        .map(row => row.name)
        .filter(table => !SWEPT.test(table));
      for (const table of tables) {
        const rows = (db.query(`SELECT * FROM "${table}"`).all() as unknown[]).map(row => JSON.stringify(row)).sort();
        values[`${name}.${table}.rows`] = rows.length;
        values[`${name}.${table}.hash`] = sha(JSON.stringify(rows));
      }
      if (name.endsWith('asks')) {
        for (const row of db
          .query('SELECT kind, state, COUNT(*) AS n FROM asks GROUP BY kind, state ORDER BY kind, state')
          .all() as {
          kind: string;
          state: string;
          n: number;
        }[])
          values[`asks.by.${row.kind}.${row.state}`] = row.n;
        const topics = db
          .query(
            "SELECT o.ask_id, o.body_json FROM ask_objects o JOIN asks a ON a.id = o.ask_id WHERE a.kind = 'topic' ORDER BY o.ask_id",
          )
          .all();
        values['asks.config-held'] = (
          db.query("SELECT COUNT(*) AS n FROM asks WHERE raise_key LIKE 'config-held:%'").get() as { n: number }
        ).n;
        values['topic.bodies.hash'] = sha(JSON.stringify(topics));
        values['topic.bodies.rows'] = topics.length;
      }
    });
  }
  const plugins = join(home, 'config/plugins.yaml');
  values['plugins.yaml.sha256'] = existsSync(plugins)
    ? createHash('sha256').update(readFileSync(plugins)).digest('hex')
    : 'none';
  return { label, values };
};

if (import.meta.main) {
  const home = process.argv[2];
  if (home === undefined) throw new Error('usage: counts.ts <fy-home> [label]');
  console.log(JSON.stringify(countHome(home, process.argv[3] ?? 'now'), null, 1));
}
