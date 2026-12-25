/**
 * DATA WALK OF ROUND S1, row 2 (geary): a home that holds an OPEN "Not heard" item (made by the NEW build, stopped with it open) is opened by the OLD build, which must show it and break
 * nothing; then the NEW build again. Nothing is pressed here (the press needs kaiya's stand-in ferret). Counts are read from a copy while no daemon runs.
 *   bun scripts/test/topics-walk/s1row2.ts --old <root> --new <root> --home <fy-home dir of the copy> --out <dir> [--stand 75]
 */
import { cp, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { boot, call, rigOf, type Running } from './lib.ts';
import { countHome, type Counts } from './counts.ts';

const arg = (n: string, d = ''): string => {
  const at = process.argv.indexOf(`--${n}`);
  return at < 0 ? d : (process.argv[at + 1] ?? d);
};
const OLD = resolve(arg('old'));
const NEW = resolve(arg('new'));
const FROM = resolve(arg('home'));
const OUT = resolve(arg('out'));
const STAND = Number(arg('stand', '75'));
await mkdir(join(OUT, 'user-home'), { recursive: true });
await cp(FROM, join(OUT, 'fy-home'), { recursive: true });
const rig = rigOf(OUT);
const say = (t: string): void => console.log(t);
const cols: Counts[] = [countHome(rig.home, '0 as handed over')];

/** Every agenda item the daemon lists, with the state and the title/about (read-only). */
const items = async (d: Running): Promise<string[]> => {
  const out: string[] = [];
  const topics = await call(d, 'GET', '/v1/topics?limit=100');
  for (const t of (topics.json?.topics ?? topics.json?.rows ?? []) as { id: string }[]) {
    for (const state of ['', '&state=closed']) {
      const list = await call(d, 'GET', `/v1/agendas?topic=${t.id}&limit=100${state}`);
      for (const row of (list.json?.agendas ?? []) as { id: string; title: string; state?: string }[]) {
        const read = await call(d, 'GET', `/v1/agendas/${row.id}`);
        const premise = String(read.json?.agenda?.premise ?? read.json?.page?.premise ?? '').slice(0, 90);
        out.push(`${t.id}/${row.id} [${String(read.json?.state ?? row.state ?? '?')}] ${row.title} :: ${premise}`);
      }
    }
  }
  return out;
};
for (const [name, tree] of [
  ['1 OLD (opens the home with the item open)', OLD],
  ['2 NEW again', NEW],
  ['3 OLD once more', OLD],
] as const) {
  const d = await boot(rig, tree);
  const found = await items(d);
  const notHeard = found.filter(l => /not heard|did not start again|has stopped/iu.test(l));
  say(`STOP ${name}: ${String(found.length)} items listed; "Not heard" items: ${String(notHeard.length)}`);
  for (const l of notHeard) say(`  ITEM ${l}`);
  await Bun.sleep(STAND * 1000);
  const log = d.log.join('');
  const stood = await d.stop();
  say(
    `  stood ${String(stood)} s; error lines: ${JSON.stringify(
      log
        .split('\n')
        .filter(l => /\b(error|refus|fail|unknown)/iu.test(l))
        .slice(0, 8),
    )}; launch lines: ${JSON.stringify(
      log
        .split('\n')
        .filter(l => /launch|starting ferret|round start/iu.test(l))
        .slice(0, 4),
    )}`,
  );
  cols.push(countHome(rig.home, name));
}
const keys = [...new Set(cols.flatMap(c => Object.keys(c.values)))].sort();
const differing = keys.filter(k => new Set(cols.map(c => String(c.values[k] ?? '-'))).size > 1);
say(
  `TABLE: ${String(keys.length)} counts at ${String(cols.length)} stops; equal at every stop: ${String(keys.length - differing.length)}; different: ${String(differing.length)}`,
);
for (const k of differing) say(`DIFF ${k}: ${cols.map(c => `[${String(c.values[k] ?? '-')}]`).join(' ')}`);
for (const k of keys.filter(key => key.includes('ask_topic_autonomy') || key.startsWith('asks.by.')))
  say(`ROW ${k}: ${cols.map(c => String(c.values[k] ?? '-')).join(' | ')}`);
