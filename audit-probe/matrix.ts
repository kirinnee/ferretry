// bun matrix.ts <hopsDir> <tipState2> <tipSql> <tipAll> <hopList(file)> <out>
// For each earlier build (OLD + every first-parent merge), lists what the TIP build reads differently: damaged / rejected / dropped.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const [dir, tipStateF, tipSqlF, tipAllF, listF, outF] = process.argv.slice(2) as string[];
const hops = ['784048c8f9', ...readFileSync(listF as string, 'utf8').split('\n').filter(Boolean).map(s => s.slice(0, 10))];
const tipState = JSON.parse(readFileSync(tipStateF as string, 'utf8')).defs as Record<string, any>;
const tipSql = JSON.parse(readFileSync(tipSqlF as string, 'utf8')) as Record<string, any>;
const tipAll = JSON.parse(readFileSync(tipAllF as string, 'utf8')) as Record<string, any>;
const short = (v: unknown) => { const s = JSON.stringify(v); return s === undefined ? '∅' : s.length > 80 ? s.slice(0, 80) + '…' : s; };
const narrowRe = /^(minimum|minLength|minItems|exclusiveMinimum|maximum|maxLength|maxItems|pattern|format|const|enum)$/;
function narrow(k: string, x: any, y: any, p: string, out: string[], parentStrict = false): void {
  if (JSON.stringify(x) === JSON.stringify(y)) return;
  if (Array.isArray(x) && Array.isArray(y)) {
    if (p.endsWith('.enum')) { const rem = x.filter(v => !y.includes(v)); if (rem.length) out.push(`${k} :: ${p} enum value removed [${rem}]`); return; }
    if (p.endsWith('.required')) { const add = y.filter((v: string) => !x.includes(v)); if (add.length) out.push(`${k} :: ${p} now required [${add}]`); return; }
    if (/\.(anyOf|oneOf)$/.test(p) && y.length < x.length) out.push(`${k} :: ${p} fewer branches ${x.length}->${y.length}`);
    for (let i = 0; i < Math.min(x.length, y.length); i++) narrow(k, x[i], y[i], `${p}[${i}]`, out); return;
  }
  if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y)) {
    const strict = x.additionalProperties === false || (p.endsWith('.properties') && parentStrict);
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (!(key in y)) { if (p.endsWith('.properties') && strict) out.push(`${k} :: ${p}.${key} property removed from a strict object`); }
      else if (!(key in x)) { if (narrowRe.test(key) && !(key === 'enum' || key === 'const')) out.push(`${k} :: ${p}.${key} tightened ${short(y[key])}`); else if (key === 'additionalProperties' && y[key] === false) out.push(`${k} :: ${p} now strict`); }
      else narrow(k, x[key], y[key], `${p}.${key}`, out, key === 'properties' && x.additionalProperties === false);
    } return;
  }
  if (/\.(type|const|pattern|minLength|minItems|minimum|exclusiveMinimum)$/.test(p) || /\.(maximum|maxLength|maxItems)$/.test(p) && typeof x === 'number' && typeof y === 'number' && y < x) out.push(`${k} :: ${p} ${short(x)} -> ${short(y)}`);
}
const rows: Record<string, string[]> = {}; const add = (h: string, hop: string) => (rows[h] ??= []).push(hop);
for (const hop of hops) {
  const sF = `${dir}/state2-${hop}.json`, qF = `${dir}/sql-${hop}.json`;
  if (!existsSync(sF)) { add('!! no dump for this build', hop); continue; }
  const st = JSON.parse(readFileSync(sF, 'utf8')).defs as Record<string, any>; const sq = JSON.parse(readFileSync(qF, 'utf8')) as Record<string, any>;
  // SQL
  for (const [name, o] of Object.entries<any>(sq)) { const n = tipSql[name]; if (!n || o.error || n.error) continue; let i = 0; while (i < o.count && i < n.count && o.hashes[i] === n.hashes[i]) i++; if (i < o.count) add(`SQLITE DAMAGED ${name}.sqlite: statement ${i} differs (old list is not a prefix of the new one)`, hop); }
  // defs
  for (const [key, o] of Object.entries<any>(st)) {
    const label = key.replace(/^(state|config)\|/, '$1 ').replace(/\|/g, '/');
    const n = tipState[key];
    if (!n) { if (o.kind === 'state') add(`state ${label} no longer declared (orphan file)`, hop); else add(`config ${label} no longer declared`, hop); continue; }
    if (o.kind === 'state' && o.format !== n.format) {
      const how = n.format === o.format + 1 ? (n.upgrade && !('none' in n.upgrade) ? `migrated by the format step` : n.store === 'sqlite-cache' ? 'cache dropped and rebuilt' : n.upgrade && 'none' in n.upgrade ? `DAMAGED lower_format (upgrade: none)` : `DAMAGED lower_format (no step)`) : n.store === 'sqlite-cache' ? 'cache dropped and rebuilt' : 'DAMAGED too_old';
      add(`state ${label} format ${o.format} -> ${n.format}: ${how}`, hop);
    }
    if (o.store !== n.store) add(`state ${label} store ${o.store} -> ${n.store}`, hop);
    if (o.path !== n.path) add(`${o.kind} ${label} path ${o.path} -> ${n.path}`, hop);
    if (o.jsonSchema && n.jsonSchema && typeof o.jsonSchema === 'object') { const out: string[] = []; narrow(label, o.jsonSchema, n.jsonSchema, 'schema', out); for (const l of out) add(`${o.kind === 'config' ? 'config' : 'state'} ${l}`, hop); }
  }
  // every other zod schema (embedded documents, hand-read stores)
  const aF = `${dir}/all-${hop}.json`;
  if (existsSync(aF)) {
    const all = JSON.parse(readFileSync(aF, 'utf8')) as Record<string, any>; const out: string[] = [];
    for (const [k, o] of Object.entries<any>(all)) { const n = tipAll[k]; if (n) narrow(k.replace('packages/', '').replace('/contract/', '/c/'), o, n, 'schema', out); }
    for (const l of out) add(`schema ${l}`, hop);
  }
}
const lines = Object.entries(rows).sort((a, b) => a[0].localeCompare(b[0])).map(([h, w]) => `${[...new Set(w)].length === hops.length ? 'ALL' : `${[...new Set(w)].length}/${hops.length}`} | ${h} | builds: ${[...new Set(w)].join(',')}`);
writeFileSync(outF as string, lines.join('\n') + '\n'); console.log(`${lines.length} hazards across ${hops.length} builds`);
