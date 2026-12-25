// bun peek-full.ts <treeRoot> <homeDataFolder> : agenda (asks.sqlite) and board (board.sqlite) of a COPY: as the archive holds it, then after this tree's installSchema.
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = process.argv[2] as string, home = process.argv[3] as string;
const { installSchema } = (await import(join(root, 'packages/core/kernel/worker-db/ops.ts'))) as any;
const handle = (d: Database) => ({ query: (sql: string, p: readonly unknown[] = []) => d.query(sql).all(...(p as never[])), run: (sql: string, p: readonly unknown[] = []) => ({ changes: d.run(sql, p as never[]).changes }), transaction: (fn: () => unknown) => d.transaction(fn)(), close: () => d.close() });
const tmp = mkdtempSync(join(tmpdir(), 'pk-'));
const open = (rel: string): Database => { const src = join(home, rel); const dst = join(tmp, rel.replaceAll('/', '_')); copyFileSync(src, dst); for (const e of ['-wal', '-shm']) { try { copyFileSync(src + e, dst + e); } catch { /* none */ } } return new Database(dst); };
const q = (d: Database, sql: string) => d.query(sql).all() as Record<string, unknown>[];
const line = (label: string, rows: Record<string, unknown>[]) => console.log(`${label}: ${JSON.stringify(rows)}`);
const snapshot = (tag: string, a: Database, b: Database) => {
  console.log(`=== ${tag}`);
  line('asks by kind/state/waiting', q(a, "select kind, state, waiting, count(*) n from asks group by 1,2,3 order by 1,2,3"));
  line('asks with answer_json', q(a, "select state, count(*) n, sum(answered_by is not null) by_set from asks where answer_json is not null group by 1"));
  line('answer times (closed_at or null; answers recorded in ask_acts)', q(a, "select id, kind, state, raised_at, closed_at, answered_by from asks where answer_json is not null order by id"));
  line('ask_acts by effect (the answers given)', q(a, "select effect, count(*) n, min(at) first_at, max(at) last_at from ask_acts group by 1")); line('ask_acts rows', q(a, "select ask_id, by, effect, at from ask_acts order by seq"));
  line('ask_versions per ask (max)', q(a, "select max(c) max_versions, count(*) asks from (select ask_id, count(*) c from ask_versions group by 1)"));
  line('tasks by lane', q(b, "select lane, count(*) n from tasks group by 1 order by 1"));
  line('tasks by stage (body.work.stage)', q(b, "select coalesce(json_extract(body,'$.work.stage'),'(none)') stage, count(*) n from tasks group by 1 order by 1"));
  line('tasks dropped/archived', q(b, "select sum(dropped) dropped, sum(archived_at is not null) archived from tasks"));
  line('events per task', q(b, "select card_id, count(*) events, sum(kind='note') notes from card_events group by 1 order by 1"));
  line('links per task', q(b, "select card_id, kind, count(*) n from card_links group by 1,2 order by 1,2"));
};
const aRaw = open('state/asks/asks.sqlite'), bRaw = open('state/board/board.sqlite');
snapshot('AS THE ARCHIVE HOLDS IT (OLD left it)', aRaw, bRaw); aRaw.close(); bRaw.close();
const a = open('state/asks/asks.sqlite'), b = open('state/board/board.sqlite');
for (const [d, mod, exp, name] of [[a, 'packages/core/asks/daemon/lib/store/schema.ts', 'ASKS_SCHEMA', 'asks.sqlite'], [b, 'packages/plugins/board/daemon/adapters/store/board-db-schema.ts', 'BOARD_DB_SCHEMA', 'board.sqlite']] as const) {
  const m = (await import(join(root, mod))) as any; try { installSchema(handle(d), m[exp], name, undefined, 'creates'); console.log(`install ${name}: OPENS`); } catch (e: any) { console.log(`install ${name}: REFUSED ${e?.name} ${String(e?.message).slice(0, 150)}`); }
}
snapshot(`AFTER this tree's installSchema (${root.split('/').at(-1)})`, a, b);
