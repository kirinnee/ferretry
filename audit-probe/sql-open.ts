// In the NEW tree: build each durable store's file with the OLD schema list (read from sql-old.json), then open it with the NEW list through the kernel's own installSchema.
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2] as string, oldFile = process.argv[3] as string;
const old = JSON.parse(readFileSync(oldFile, 'utf8')) as Record<string, any>;
const { installSchema } = (await import(join(root, 'packages/core/kernel/worker-db/ops.ts'))) as any;
const wrap = (d: Database) => ({ query: (sql: string, p: unknown[] = []) => d.query(sql).all(...(p as never[])), run: (sql: string, p: unknown[] = []) => ({ changes: d.run(sql, p as never[]).changes }), transaction: (fn: () => unknown) => d.transaction(fn)(), close: () => d.close() });
const targets: Record<string, [string, string]> = {
  asks: ['packages/core/asks/daemon/lib/store/schema.ts', 'ASKS_SCHEMA'],
  lineage: ['packages/core/ferrets/daemon/lib/registry/lineage-schema.ts', 'LINEAGE_SCHEMA'],
  board: ['packages/plugins/board/daemon/adapters/store/board-db-schema.ts', 'BOARD_DB_SCHEMA'],
  loops: ['packages/plugins/loops/daemon/lib/schema.ts', 'LOOPS_SCHEMA'],
  tailLog: ['packages/core/ferrets/daemon/lib/tail-log/schema.ts', 'TAIL_LOG_SCHEMA'],
  launchLedger: ['packages/core/ferrets/tail/adapters/launch-ledger.ts', 'LAUNCH_SCHEMA'],
};
for (const [name, [f, e]] of Object.entries(targets)) {
  const mod = (await import(join(root, f))) as any;
  const db = new Database(':memory:'); const h = wrap(db);
  try {
    installSchema(h, old[name].text, name + '.sqlite');
    // a real row in every table's absence is not needed: the hash decides
    try { installSchema(h, mod[e], name + '.sqlite', undefined, name === 'tailLog' || name === 'launchLedger' ? 'creates-and-columns' : 'creates'); console.log(`${name}: OLD-built file opens with the NEW list (${old[name].count} -> ${mod[e].length} statements): OPENS`); }
    catch (err: any) { console.log(`${name}: OLD-built file refused by the NEW build: ${err?.name ?? ''} ${String(err?.message ?? err).slice(0, 200)}${err?.damage ? ' ' + JSON.stringify(err.damage).slice(0, 200) : ''}: DAMAGED`); }
  } catch (err) { console.log(`${name}: could not build the OLD file: ${String(err).slice(0, 150)}`); }
  db.close();
}
