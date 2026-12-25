// Read-only: parse every file of a data folder with the schemas of the tree it is run in (declared state + config defs).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
const root = process.argv[2] as string, folder = process.argv[3] as string;
const files: string[] = [];
const skip = new Set(['node_modules', '.git', 'tests', 'dist', 'coverage', '.worktrees']);
(function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') && !name.endsWith('.worker.ts') && /define(State|Config)\(/.test(readFileSync(p, 'utf8'))) files.push(p);
  }
})(join(root, 'packages'));
const defs: any[] = [];
for (const f of files.sort()) {
  const mod = (await import(f).catch(() => ({}))) as Record<string, unknown>;
  for (const v of Object.values(mod)) for (const d of Array.isArray(v) ? v : [v]) if (d && typeof d === 'object' && ((d as any).kind === 'state' || (d as any).kind === 'config')) defs.push(d);
}
const toRe = (p: string) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+') + '$');
const stateDefs = defs.filter(d => d.kind === 'state').map(d => ({ d, re: toRe(d.path) }));
const cfgDefs = defs.filter(d => d.kind === 'config');
const yaml = (globalThis as any).Bun?.YAML;
const out: string[] = [];
const allFiles: string[] = [];
(function walk(dir: string): void { for (const n of readdirSync(dir)) { const p = join(dir, n); const s = statSync(p); if (s.isDirectory()) walk(p); else allFiles.push(p); } })(folder);
const tally: Record<string, number> = {};
for (const file of allFiles.sort()) {
  const rel = relative(folder, file);
  if (/\.(sqlite|db)(-wal|-shm)?$/.test(rel) || rel.startsWith('config/.schema/')) continue;
  let def: any; let how = '';
  const m = /^state\/([^/]+)\/(.+)$/.exec(rel);
  if (m) { const sub = m[2] as string; const hit = stateDefs.find(x => x.re.test(sub)); if (hit) { def = hit.d; how = `state ${m[1]}/${def.name}`; } }
  if (!def && rel.startsWith('config/') && /\.ya?ml$/.test(rel)) {
    const sub = rel.slice('config/'.length);
    const hit = cfgDefs.find((d: any) => (d.file && d.file === sub) || (d.dir && sub.startsWith(d.dir.replace(/\/?$/, '/'))));
    if (hit) { def = hit; how = `config ${hit.file ?? hit.dir}`; }
  }
  if (!def || !def.schema) { tally.undeclared = (tally.undeclared ?? 0) + 1; out.push(`--     ${rel} (no def)`); continue; }
  let text: string; try { text = readFileSync(file, 'utf8'); } catch { continue; }
  const docs: unknown[] = [];
  try {
    if (def.store === 'jsonl') for (const line of text.split('\n')) { if (line.trim()) docs.push(JSON.parse(line)); }
    else if (rel.endsWith('.json') || def.store === 'json') docs.push(JSON.parse(text));
    else docs.push(yaml ? yaml.parse(text) : undefined);
  } catch (e) { out.push(`PARSE  ${rel} [${how}] ${String(e).slice(0, 100)}`); tally.parse = (tally.parse ?? 0) + 1; continue; }
  let bad = 0; const why = new Set<string>();
  for (const doc of docs) {
    if (doc === undefined || doc === null) continue;
    let r = def.schema.safeParse(doc);
    if (!r.success && def.kind === 'state' && typeof doc === 'object' && !Array.isArray(doc) && 'format' in (doc as any)) { const { format: _f, ...body } = doc as any; const r2 = def.schema.safeParse(body); if (r2.success) r = r2; }
    if (!r.success) { bad++; for (const i of r.error.issues.slice(0, 2)) why.add(`${i.path.join('.')}: ${i.code} ${i.message.slice(0, 80)}`); }
  }
  const key = bad ? 'REJECT' : 'ok';
  tally[key] = (tally[key] ?? 0) + 1;
  out.push(`${bad ? 'REJECT' : 'ok    '} ${rel} [${how}] docs=${docs.length}${bad ? ` bad=${bad} :: ${[...why].join(' | ')}` : ''}`);
}
console.log(JSON.stringify(tally));
console.log(out.filter(l => !l.startsWith('ok')).join('\n'));
console.log('--- ok files:', out.filter(l => l.startsWith('ok')).length);
