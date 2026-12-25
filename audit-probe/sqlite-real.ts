// bun sqlite-real.ts <treeRoot> <homeDataFolder> : every SQLite file of the home (a COPY): rows per table before, the store's own installSchema with this tree's list for the durable ones, rows after.
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = process.argv[2] as string, home = process.argv[3] as string;
const { installSchema } = (await import(join(root, 'packages/core/kernel/worker-db/ops.ts'))) as any;
const handle = (d: Database) => ({ query: (sql: string, p: readonly unknown[] = []) => d.query(sql).all(...(p as never[])), run: (sql: string, p: readonly unknown[] = []) => ({ changes: d.run(sql, p as never[]).changes }), transaction: (fn: () => unknown) => d.transaction(fn)(), close: () => d.close() });
const targets: Record<string, [string, string, 'creates' | 'creates-and-columns']> = {
  'asks.sqlite': ['packages/core/asks/daemon/lib/store/schema.ts', 'ASKS_SCHEMA', 'creates'],
  'lineage.sqlite': ['packages/core/ferrets/daemon/lib/registry/lineage-schema.ts', 'LINEAGE_SCHEMA', 'creates'],
  'board.sqlite': ['packages/plugins/board/daemon/adapters/store/board-db-schema.ts', 'BOARD_DB_SCHEMA', 'creates'],
  'loops.sqlite': ['packages/plugins/loops/daemon/lib/schema.ts', 'LOOPS_SCHEMA', 'creates'],
  'tails.sqlite': ['packages/core/ferrets/daemon/lib/tail-log/schema.ts', 'TAIL_LOG_SCHEMA', 'creates-and-columns'],
  'launches.sqlite': ['packages/core/ferrets/tail/adapters/launch-ledger.ts', 'LAUNCH_SCHEMA', 'creates-and-columns'],
};
const counts = (d: Database): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const t of d.query("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all() as { name: string }[]) {
    if (/_(data|idx|content|docsize|config)$/u.test(t.name) && d.query(`select 1 from sqlite_master where name='${t.name.replace(/_(data|idx|content|docsize|config)$/u, '')}'`).get()) continue; // fts5 shadow tables
    try { out[t.name] = (d.query(`select count(*) c from "${t.name}"`).get() as any).c; } catch { out[t.name] = -1; }
  }
  return out;
};
const files: string[] = [];
(function walk(d: string): void { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(sqlite|db)$/u.test(n)) files.push(p); } })(home);
const tmp = mkdtempSync(join(tmpdir(), 'sqr-'));
console.log('file | store | table | rows before | rows after | verdict');
for (const f of files.sort()) {
  const base = f.split('/').at(-1) as string; const t = targets[base]; const rel = f.slice(home.length + 1);
  const copy = join(tmp, `${files.indexOf(f)}-${base}`); copyFileSync(f, copy); for (const ext of ['-wal', '-shm']) { try { copyFileSync(f + ext, copy + ext); } catch { /* no such side file */ } }
  const d = new Database(copy); const before = counts(d);
  if (!t) { for (const [n, c] of Object.entries(before)) console.log(`${rel} | cache-or-other | ${n} | ${c} | - | not opened by this tool (format number of its def is the same in OLD and S2, so it is kept as it is)`); d.close(); continue; }
  const mod = (await import(join(root, t[0]))) as any;
  let verdict = 'OPENS'; try { installSchema(handle(d), mod[t[1]], base, undefined, t[2]); } catch (e: any) { verdict = `REFUSED ${e?.name ?? ''} ${String(e?.message ?? e).slice(0, 120)}`; }
  const after = counts(d);
  for (const n of new Set([...Object.keys(before), ...Object.keys(after)])) console.log(`${rel} | durable | ${n} | ${before[n] ?? '(none)'} | ${after[n] ?? '(none)'} | ${verdict}${before[n] !== undefined && before[n] !== after[n] ? ' ROWS CHANGED' : ''}`);
  d.close();
}
