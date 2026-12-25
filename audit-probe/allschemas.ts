// bun allschemas.ts dump <root> <out> | diff <oldOut> <newOut> <report>
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';
const [mode, a, b, c] = process.argv.slice(2) as string[];
const skipDir = new Set(['node_modules', '.git', 'tests', 'dist', 'coverage', '.worktrees', 'examples', 'app', 'cli', 'public', 'generated', 'testing', 'support', 'fixtures']);
function* walk(dir: string): Generator<string> {
  for (const n of readdirSync(dir)) { if (skipDir.has(n)) continue; const p = join(dir, n); if (statSync(p).isDirectory()) yield* walk(p); else if (/\.ts$/.test(n) && !/\.(test|d|worker)\.ts$/.test(n)) yield p; }
}
const wanted = (rel: string) => /\/contract\//.test(rel) || /(schema|wire|state|record|store|file|document|config|receipt|ledger|journal)s?[a-z-]*\.ts$/.test(rel);
if (mode === 'dump') {
  const root = a as string; const out: Record<string, unknown> = {}; let files = 0, errs = 0;
  for (const f of walk(join(root, 'packages'))) {
    const rel = relative(root, f); if (!wanted(rel) || !/packages\/(core|plugins)\//.test(rel)) continue;
    let mod: any; try { mod = await import(f); files++; } catch { errs++; continue; }
    for (const [name, v] of Object.entries<any>(mod)) {
      if (!v || typeof v !== 'object' || !('_zod' in v)) continue;
      try { out[`${rel}#${name}`] = z.toJSONSchema(v, { unrepresentable: 'any', io: 'input' }); } catch { /* skip */ }
    }
  }
  writeFileSync(b as string, JSON.stringify(out)); console.log(`${Object.keys(out).length} schemas from ${files} modules (${errs} not importable)`);
} else {
  const o = JSON.parse(readFileSync(a as string, 'utf8')) as Record<string, any>, n = JSON.parse(readFileSync(b as string, 'utf8')) as Record<string, any>;
  const rows: string[] = []; const short = (v: unknown) => { const s = JSON.stringify(v); return s === undefined ? '∅' : s.length > 90 ? s.slice(0, 90) + '…' : s; };
  const cmp = (k: string, x: any, y: any, p: string): void => {
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    if (Array.isArray(x) && Array.isArray(y)) {
      if (p.endsWith('.enum')) { const rem = x.filter(v => !y.includes(v)); if (rem.length) rows.push(`NARROW-ENUM ${k} ${p} removed=[${rem}]`); return; }
      if (p.endsWith('.required')) { const add = y.filter((v: string) => !x.includes(v)); if (add.length) rows.push(`NEW-REQUIRED ${k} ${p} added=[${add}]`); return; }
      if (/\.(anyOf|oneOf)$/.test(p)) { if (y.length < x.length) rows.push(`FEWER-BRANCHES ${k} ${p} ${x.length}->${y.length}`); for (let i = 0; i < Math.min(x.length, y.length); i++) cmp(k, x[i], y[i], `${p}[${i}]`); return; }
      for (let i = 0; i < Math.min(x.length, y.length); i++) cmp(k, x[i], y[i], `${p}[${i}]`); return;
    }
    if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y)) {
      const strict = x.additionalProperties === false;
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (!(key in y)) { if (p.endsWith('.properties') && strict) rows.push(`REMOVED-PROP-ON-STRICT ${k} ${p}.${key}`); else if (/^(minimum|minLength|minItems|exclusiveMinimum|maximum|maxLength|maxItems|pattern|format|const|enum)$/.test(key)) { /* loosened */ } else if (key !== 'default' && key !== 'description') rows.push(`REMOVED ${k} ${p}.${key}`); }
        else if (!(key in x)) { if (/^(minimum|minLength|minItems|exclusiveMinimum|maximum|maxLength|maxItems|pattern|format|const|enum)$/.test(key)) rows.push(`TIGHTER ${k} ${p}.${key} ${short(y[key])}`); else if (key === 'additionalProperties' && y[key] === false) rows.push(`NOW-STRICT ${k} ${p}`); }
        else cmp(k, x[key], y[key], `${p}.${key}`);
      }
      return;
    }
    if (/\.(type|const|pattern|format|minLength|minItems|minimum|maximum|maxLength|maxItems|exclusiveMinimum|exclusiveMaximum|additionalProperties)$/.test(p)) rows.push(`CHANGED ${k} ${p} ${short(x)} -> ${short(y)}`);
  };
  let missing = 0;
  for (const [k, x] of Object.entries(o)) { if (!(k in n)) { missing++; continue; } cmp(k, x, n[k], 'schema'); }
  rows.sort(); writeFileSync(c as string, rows.join('\n') + '\n'); console.log(`${rows.length} narrowing-type differences; ${missing} OLD schemas have no same-named export in the new tree (of ${Object.keys(o).length})`);
}
