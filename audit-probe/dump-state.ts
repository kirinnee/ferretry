// Read-only probe: imports every module that declares defineState/defineConfig under a tree and prints each def as JSON
// (shape as JSON Schema). Run: bun dump-state.ts <treeRoot> <outFile>
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';

const root = process.argv[2] as string;
const out = process.argv[3] as string;
const files: string[] = [];
const skip = new Set(['node_modules', '.git', 'tests', 'dist', 'coverage', '.worktrees']);
function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p);
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') && !name.endsWith('.worker.ts')) {
      const text = readFileSync(p, 'utf8');
      if (/define(State|Config)\(/.test(text)) files.push(p);
    }
  }
}
walk(join(root, 'packages'));
const defs: Record<string, unknown> = {};
const errors: string[] = [];
const plain = (value: unknown): unknown => {
  if (typeof value === 'function') return undefined;
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const r = plain(v);
      if (r !== undefined) o[k] = r;
    }
    return o;
  }
  return value;
};
for (const file of files.sort()) {
  let mod: Record<string, unknown>;
  try {
    mod = (await import(file)) as Record<string, unknown>;
  } catch (e) {
    errors.push(`${relative(root, file)}: import failed: ${String(e).slice(0, 200)}`);
    continue;
  }
  for (const [exportName, value] of Object.entries(mod)) {
    const list = Array.isArray(value) ? value : [value];
    list.forEach((def, i) => {
      if (!def || typeof def !== 'object') return;
      const d = def as Record<string, unknown>;
      if (d.kind !== 'state' && d.kind !== 'config') return;
      const key = `${relative(root, file)}#${exportName}${Array.isArray(value) ? `[${i}]` : ''}`;
      const { schema, upgrade, ...rest } = d;
      let json: unknown = null;
      if (schema && typeof (schema as { _zod?: unknown })._zod === 'object') {
        try {
          json = z.toJSONSchema(schema as z.ZodType, { unrepresentable: 'any', io: 'input' });
        } catch (e) {
          json = `UNREPRESENTABLE: ${String(e).slice(0, 120)}`;
        }
      }
      const u = upgrade as Record<string, unknown> | undefined;
      defs[key] = {
        ...(plain(rest) as object),
        upgrade: u === undefined ? undefined : 'none' in u ? { none: u.none } : { from: u.from, add: u.add, backfill: u.backfill, run: typeof u.run },
        jsonSchema: json,
      };
    });
  }
}
writeFileSync(out, JSON.stringify({ root, errors, defs }, null, 1));
console.log(`${Object.keys(defs).length} defs, ${errors.length} import errors, ${files.length} files -> ${out}`);
