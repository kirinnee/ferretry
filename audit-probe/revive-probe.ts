// bun revive-probe.ts <treeRoot> : the exact UPDATE of AsksStore.reviveLostAnswers (cut out of the source) against the tree's real asks tables with made-up rows.
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2] as string;
const src = readFileSync(join(root, 'packages/core/asks/daemon/adapters/store/asks-store.ts'), 'utf8');
const m = /sql: `(UPDATE outbox[\s\S]*?)`,\s*params/.exec(src);
if (!m) { console.log('no reviveLostAnswers UPDATE in this tree (U): nothing is brought back at start'); process.exit(0); }
const SQL = (m[1] as string).replace('${START_TRIES}', '10');
const std = (await import(join(root, 'packages/core/kernel/worker-db/schema.ts'))) as any;
const asks = (await import(join(root, 'packages/core/asks/daemon/lib/store/schema.ts'))) as any;
const stdList = Object.values(std).find((v: any) => Array.isArray(v) && v.some((s: string) => /CREATE TABLE outbox/.test(s))) as string[];
const d = new Database(':memory:');
for (const s of stdList) d.run(s);
for (const s of asks.ASKS_SCHEMA as string[]) { try { d.run(s); } catch (e: any) { /* fts/triggers irrelevant */ } }
console.log('outbox columns:', (d.query('PRAGMA table_info(outbox)').all() as any[]).map(c => c.name).join(','));
const now = Date.now(), iso = (ms: number) => new Date(ms).toISOString(), DAY = 86400000;
const cols = (d.query('PRAGMA table_info(outbox)').all() as any[]).map(c => c.name);
const put = (id: string, o: Record<string, unknown>) => { const row: Record<string, unknown> = { effect_id: 'deliver:' + id, kind: 'deliver', state: 'dead', attempts: 10, lease_until: 0, payload: JSON.stringify({ ferret: 'abc-123', text: 'made up answer' }), ...o }; const k = Object.keys(row).filter(c => cols.includes(c)); try { d.run(`INSERT INTO outbox (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, k.map(c => row[c]) as never[]); } catch (e: any) { console.log('insert', id, 'failed:', String(e.message).slice(0, 140)); } };
const act = (id: string, at: string) => d.run('INSERT INTO ask_acts (answer_id, seq, ask_id, raiser, raise_key, by, effect, answer_json, at) VALUES (?,?,?,?,?,?,?,?,?)', [id, Number(id.slice(1)), 1, 'madeup', null, 'owner', 'answer', '{}', at]);
const cases: Array<[string, Record<string, unknown>, string]> = [
  ['a1 dead, 2 days old, readable', {}, iso(now - 2 * DAY)], ['a2 dead, 9 days old', {}, iso(now - 9 * DAY)],
  ['a3 dead, unreadable payload', { payload: '{ half' }, iso(now - 1 * DAY)], ['a4 dead, held (hold:1)', { payload: JSON.stringify({ ferret: 'x', text: 'y', hold: 1 }) }, iso(now - 1 * DAY)],
  ['a5 pending already', { state: 'pending', attempts: 0 }, iso(now - 1 * DAY)], ['a6 dead, other kind', { kind: 'notify' }, iso(now - 1 * DAY)],
  ['a7 dead, no text', { payload: JSON.stringify({ ferret: 'x' }) }, iso(now - 1 * DAY)],
];
for (const [label, o, at] of cases) { const id = label.split(' ')[0] as string; put(id, o); act(id, at); }
const state = () => (d.query("SELECT effect_id, state, attempts FROM outbox ORDER BY effect_id").all() as any[]).map(r => `${r.effect_id.slice(8)}:${r.state}/${r.attempts}`).join(' ');
const notBefore = iso(now - 7 * DAY);
console.log('before         :', state());
for (const n of [1, 2, 3]) { const r = d.run(SQL, [notBefore]); console.log(`start ${n}, changes=${r.changes}:`, state()); }
