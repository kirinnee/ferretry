// Read-only: parse every declared file of a data folder with the schemas of the tree this runs in.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { collect } from './collect.ts';
const root = process.argv[2] as string, folder = process.argv[3] as string;
const { found } = await collect(root);
const toRe = (p: string) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+') + '$');
const stateDefs = [...found.values()].filter(f => f.def.kind === 'state').map(f => ({ d: f.def, owner: f.key.split('|')[1] as string, re: toRe(f.def.path) }));
const cfg = [...found.values()].filter(f => f.def.kind === 'config').map(f => f.def);
const yaml = (globalThis as any).Bun?.YAML;
const all: string[] = [];
(function walk(dir: string): void { for (const n of readdirSync(dir)) { const p = join(dir, n); const s = statSync(p); if (s.isDirectory()) walk(p); else all.push(p); } })(folder);
const rows: string[] = []; const tally: Record<string, number> = {};
const bump = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);
for (const file of all.sort()) {
  const rel = relative(folder, file);
  if (/\.(sqlite|db)(-wal|-shm)?$/.test(rel) || rel.startsWith('config/.schema/') || rel.startsWith('logs/') || rel.includes('/agent-homes/') || rel.startsWith('fleet/homes/') || rel.includes('/history-pool/') || rel.includes('/sessions/') || rel.endsWith('.md') || rel.endsWith('.lease') || rel.endsWith('.lock')) continue;
  let def: any; let how = '';
  const m = /^state\/([^/]+)\/(.+)$/.exec(rel);
  if (m) { const hit = stateDefs.find(x => x.owner === m[1] && x.re.test(m[2] as string)); if (hit) { def = hit.d; how = `state ${m[1]}/${def.name}`; } }
  else if (rel.startsWith('config/') && /\.ya?ml$/.test(rel)) {
    const sub = rel.slice(7); const top = sub.split('/')[0] as string;
    const hit = cfg.find((d: any) => d.shape === 'file' && d.file === sub);
    if (hit) { def = hit; how = `config ${sub}`; }
    else { const name = (sub.split('/').pop() as string).replace(/\.ya?ml$/, ''); const c = cfg.filter((d: any) => d.shape === 'collection' && (d.name as RegExp).test?.(name) && JSON.stringify(d.collection ?? d.dir ?? d.folder ?? '').includes(top)); if (c.length) { def = c[0]; how = `config ${top}/*`; } }
  }
  if (!def?.schema) { bump('undeclared'); rows.push(`--     ${rel} (no declared def)`); continue; }
  const text = readFileSync(file, 'utf8'); const docs: unknown[] = [];
  try { if (def.store === 'jsonl') { for (const l of text.split('\n')) if (l.trim()) docs.push(JSON.parse(l)); } else if (rel.endsWith('.json')) docs.push(JSON.parse(text)); else docs.push(yaml ? yaml.parse(text) : undefined); } catch (e) { bump('parse'); rows.push(`PARSE  ${rel} [${how}] ${String(e).slice(0, 80)}`); continue; }
  let bad = 0; const why = new Set<string>();
  for (const doc of docs) { if (doc == null) continue; let r = def.schema.safeParse(doc); if (!r.success && typeof doc === 'object' && 'format' in (doc as any)) { const { format: _f, ...b } = doc as any; const r2 = def.schema.safeParse(b); if (r2.success) r = r2; } if (!r.success) { bad++; for (const i of r.error.issues.slice(0, 2)) why.add(`${i.path.join('.')}: ${i.code} ${i.message.slice(0, 70)}`); } }
  bump(bad ? 'REJECT' : 'ok'); rows.push(`${bad ? 'REJECT' : 'ok    '} ${rel} [${how}] docs=${docs.length}${bad ? ` bad=${bad} :: ${[...why].join(' | ')}` : ''}`);
}
console.log(JSON.stringify(tally)); console.log(rows.filter(r => !r.startsWith('ok')).join('\n'));
console.log('ok files:'); console.log(rows.filter(r => r.startsWith('ok')).map(r => r.split(' [')[0]!.slice(7)).join(' ').slice(0, 1800));
