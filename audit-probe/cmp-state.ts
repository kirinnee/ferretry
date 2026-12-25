import { readFileSync, writeFileSync } from 'node:fs';
const a = JSON.parse(readFileSync('/home/kirin/audit1/out/state-old.json', 'utf8')).defs as Record<string, any>;
const b = JSON.parse(readFileSync('/home/kirin/audit1/out/state-tip.json', 'utf8')).defs as Record<string, any>;
const lines: string[] = [];
const say = (k: string, s: string) => lines.push(`${k} :: ${s}`);
const short = (v: unknown) => { const s = JSON.stringify(v); return s === undefined ? 'undefined' : s.length > 220 ? s.slice(0, 220) + '…' : s; };
function diff(k: string, o: any, n: any, path: string): void {
  if (JSON.stringify(o) === JSON.stringify(n)) return;
  if (Array.isArray(o) && Array.isArray(n)) {
    if (path.endsWith('.enum') || path.endsWith('.required')) {
      const os = new Set(o.map(String)), ns = new Set(n.map(String));
      const added = [...ns].filter(x => !os.has(x)), removed = [...os].filter(x => !ns.has(x));
      say(k, `${path}: ${path.endsWith('.enum') ? 'ENUM' : 'REQUIRED'} added=[${added}] removed=[${removed}]`);
      return;
    }
    if (o.length !== n.length) say(k, `${path}: list length ${o.length}->${n.length}`);
    for (let i = 0; i < Math.min(o.length, n.length); i++) diff(k, o[i], n[i], `${path}[${i}]`);
    return;
  }
  if (o && n && typeof o === 'object' && typeof n === 'object' && !Array.isArray(o) && !Array.isArray(n)) {
    for (const key of new Set([...Object.keys(o), ...Object.keys(n)])) {
      if (!(key in o)) say(k, `${path}.${key}: ADDED ${short(n[key])}`);
      else if (!(key in n)) say(k, `${path}.${key}: REMOVED ${short(o[key])}`);
      else diff(k, o[key], n[key], `${path}.${key}`);
    }
    return;
  }
  say(k, `${path}: ${short(o)} -> ${short(n)}`);
}
const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
for (const k of [...keys].sort()) {
  if (!(k in a)) { say(k, `NEW-ONLY ${short({ name: b[k].name ?? b[k].file, path: b[k].path, store: b[k].store, format: b[k].format })}`); continue; }
  if (!(k in b)) { say(k, `OLD-ONLY (gone) ${short({ name: a[k].name ?? a[k].file, path: a[k].path, store: a[k].store, format: a[k].format })}`); continue; }
  const { jsonSchema: oj, ...or } = a[k]; const { jsonSchema: nj, ...nr } = b[k];
  diff(k, or, nr, 'def');
  diff(k, oj, nj, 'schema');
}
writeFileSync('/home/kirin/audit1/out/state-diff.txt', lines.join('\n') + '\n');
console.log(lines.length, 'diff lines;', new Set(lines.map(l => l.split(' :: ')[0])).size, 'defs changed');
