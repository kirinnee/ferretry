// bun sqlite-real.ts <treeRoot> <homeDataFolder> : each durable store's REAL file (a COPY) opened with this tree's schema list through the kernel's installSchema.
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = process.argv[2] as string, home = process.argv[3] as string;
const { installSchema } = (await import(join(root, 'packages/core/kernel/worker-db/ops.ts'))) as any;
const wrap = (d: Database) => ({ query: (sql: string, p: unknown[] = []) => d.query(sql).all(...(p as never[])), run: (sql: string, p: unknown[] = []) => ({ changes: d.run(sql, p as never[]).changes }), exec: (sql: string) => d.exec(sql) });
const targets: Record<string, [string, string, string]> = {
  'asks.sqlite': ['packages/core/asks/daemon/lib/store/schema.ts', 'ASKS_SCHEMA', 'asks'],
  'lineage.sqlite': ['packages/core/ferrets/daemon/lib/registry/lineage-schema.ts', 'LINEAGE_SCHEMA', 'lineage'],
  'board.sqlite': ['packages/plugins/board/daemon/adapters/store/board-db-schema.ts', 'BOARD_DB_SCHEMA', 'board'],
  'loops.sqlite': ['packages/plugins/loops/daemon/lib/schema.ts', 'LOOPS_SCHEMA', 'loops'],
};
const files: string[] = [];
(function walk(d: string): void { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(sqlite|db)$/u.test(n)) files.push(p); } })(home);
const tmp = mkdtempSync(join(tmpdir(), 'sqr-'));
for (const f of files.sort()) {
  const base = f.split('/').at(-1) as string; const t = targets[base];
  const copy = join(tmp, `${files.indexOf(f)}-${base}`); copyFileSync(f, copy);
  const db = new Database(copy); const h = wrap(db);
  let meta = ''; try { meta = JSON.stringify(db.query('select * from meta').all()).slice(0, 120); } catch { meta = 'no meta table'; }
  if (!t) { console.log(`SKIP ${f.slice(home.length)} (not one of the 4 durable lists I know) meta=${meta}`); db.close(); continue; }
  const mod = (await import(join(root, t[0]))) as any;
  try { installSchema(h, mod[t[1]], base, undefined, 'creates'); const rows = (sql: string) => { try { return (db.query(sql).get() as any)?.c; } catch { return '?'; } };
    const extra = t[2] === 'asks' ? ` asks=${rows('select count(*) c from asks')} versions=${rows('select count(*) c from ask_versions')}` : t[2] === 'board' ? ` tasks=${rows('select count(*) c from tasks')}` : '';
    console.log(`OPEN  ${f.slice(home.length)} with ${t[2]} list${extra}`); }
  catch (e: any) { console.log(`REFUSED ${f.slice(home.length)}: ${e?.name ?? ''} ${String(e?.message ?? e).slice(0, 200)}`); }
  db.close();
}
