// bun dump2.ts <treeRoot> <out> : one JSON record per def (shape as JSON Schema), keyed stably.
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { collect } from './collect.ts';
const root = process.argv[2] as string, out = process.argv[3] as string;
const { found, errors } = await collect(root);
const plain = (v: any): any => typeof v === 'function' ? undefined : Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]).filter(([, x]) => x !== undefined)) : v;
const defs: Record<string, unknown> = {};
for (const [key, { def, where }] of found) {
  const { schema, upgrade, ...rest } = def;
  let json: unknown = null;
  if (schema && typeof schema === 'object' && '_zod' in schema) { try { json = z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' }); } catch (e) { json = `UNREPRESENTABLE ${String(e).slice(0, 100)}`; } }
  defs[key] = { where, ...plain(rest), upgrade: upgrade === undefined ? undefined : 'none' in upgrade ? { none: upgrade.none } : { from: upgrade.from, add: upgrade.add, backfill: upgrade.backfill, run: typeof upgrade.run }, jsonSchema: json };
}
writeFileSync(out, JSON.stringify({ root, errors, defs }, null, 1));
console.log(`${Object.keys(defs).length} defs (${Object.values<any>(defs).filter(d => d.kind === 'state').length} state, ${Object.values<any>(defs).filter(d => d.kind === 'config').length} config), ${errors.length} import errors`);
for (const e of errors.slice(0, 5)) console.log('  ERR', e);
