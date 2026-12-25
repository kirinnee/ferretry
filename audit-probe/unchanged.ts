import { readFileSync, writeFileSync } from 'node:fs';
const o = JSON.parse(readFileSync('/home/kirin/audit1/out/state2-old.json', 'utf8')).defs as Record<string, any>;
const t = JSON.parse(readFileSync('/home/kirin/audit1/out/state2-tip.json', 'utf8')).defs as Record<string, any>;
const same: Record<string, string[]> = {}; const changed: string[] = []; const nw: string[] = [];
for (const [k, d] of Object.entries<any>(t)) {
  const [kind, owner0, name] = k.split('|'); const owner = (owner0 ?? '').replace(/^file:packages\//, '');
  const b = o[k];
  if (!b) { nw.push(`${kind} ${owner}/${name} (${d.path ?? d.file ?? ''} ${d.store ?? ''} f${d.format ?? '-'})`); continue; }
  const strip = (x: any) => { const { where, ...r } = x; return JSON.stringify(r); };
  if (strip(b) === strip(d)) (same[`${kind} ${owner}`] ??= []).push(`${name}${d.path ? '' : ''}`); else changed.push(`${kind} ${owner}/${name}`);
}
const lines = Object.entries(same).sort().map(([g, n]) => `${g}: ${n.join(', ')}`);
console.log('UNCHANGED (identical path/store/format/upgrade and identical JSON Schema):');
console.log(lines.join('\n').replace(/\/\^[^,]*\$\/u?/g, '<collection>'));
console.log('\nCHANGED:', changed.join('; '));
console.log('\nNEW:', nw.join('; '));
console.log('\ncounts: unchanged', Object.values(same).flat().length, 'changed', changed.length, 'new', nw.length);
// acceptable stored schema hashes per sqlite store at the tip
import { createHash } from 'node:crypto';
const sql = JSON.parse(readFileSync('/home/kirin/audit1/out/sql-tip.json', 'utf8')) as Record<string, any>;
const S = '\n;\n'; const std = sql.STANDARD.text as string[]; const acc: Record<string, string[]> = {};
for (const [name, v] of Object.entries<any>(sql)) { if (name === 'STANDARD') continue; const h = createHash('sha256').update(std.join(S), 'utf8'); const list = [h.copy().digest('hex')]; for (const s of v.text) { h.update(S + s, 'utf8'); list.push(h.copy().digest('hex')); } acc[name] = list; }
writeFileSync('/home/kirin/audit1/out/accepted-hashes.json', JSON.stringify({ note: 'meta.schema_hash of a worker-db file must equal one of these (the full-list hash is the LAST entry); computed from the tip schema lists exactly as kernel/worker-db/ops.ts does', tip: process.argv[2], stores: Object.fromEntries(Object.entries(acc).map(([n, l]) => [n, { fullHash: l[l.length - 1], acceptedPrefixHashes: l.length, hashes: l }])) }, null, 1));
console.log('\nfull-list hashes:'); for (const [n, l] of Object.entries(acc)) console.log(n, l[l.length - 1]);
