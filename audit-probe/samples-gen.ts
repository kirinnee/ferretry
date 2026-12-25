// Phase 1 (run in the OLD tree): sample every def's schema, keep what the OLD schema itself accepts.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { gen } from './lib-gen.ts';
const root = process.argv[2] as string, out = process.argv[3] as string;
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
const result: Record<string, { name: string; kind: string; generated: number; accepted: number; samples: unknown[] }> = {};
for (const file of files.sort()) {
  const mod = (await import(file).catch(() => ({}))) as Record<string, unknown>;
  for (const [exp, value] of Object.entries(mod)) {
    (Array.isArray(value) ? value : [value]).forEach((def: any, i: number) => {
      if (!def || typeof def !== 'object' || (def.kind !== 'state' && def.kind !== 'config') || !def.schema || typeof def.schema.safeParse !== 'function') return;
      const key = `${relative(root, file)}#${exp}${Array.isArray(value) ? `[${i}]` : ''}`;
      let js: any;
      try { js = z.toJSONSchema(def.schema, { unrepresentable: 'any', io: 'input' }); } catch { return; }
      const seen = new Set<string>(); const samples: unknown[] = []; let generated = 0;
      for (const mode of ['min', 'full'] as const) for (let v = 0; v < 14; v++) {
        let s: unknown; try { s = gen(js, mode, v); } catch { continue; }
        if (def.store === 'json' && s && typeof s === 'object' && !Array.isArray(s) && 'format' in (def.schema.shape ?? {}) === false && def.format) { /* the host stamps format; sample is the body */ }
        const text = JSON.stringify(s); if (text === undefined || seen.has(text)) continue; seen.add(text); generated++;
        if (def.schema.safeParse(s).success) samples.push(s);
      }
      result[key] = { name: def.name ?? def.file ?? def.dir ?? '?', kind: def.kind, generated, accepted: samples.length, samples };
    });
  }
}
writeFileSync(out, JSON.stringify(result));
const n = Object.values(result);
console.log(`${n.length} schema defs; samples generated ${n.reduce((a, b) => a + b.generated, 0)}, accepted by OLD ${n.reduce((a, b) => a + b.accepted, 0)}; defs with 0 accepted: ${n.filter(x => x.accepted === 0).map(x => x.name).join(',')}`);
