import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { collect } from './collect.ts';
import { gen } from './lib-gen.ts';
const root = process.argv[2] as string, out = process.argv[3] as string;
const { found } = await collect(root);
const result: Record<string, { generated: number; accepted: number; samples: unknown[] }> = {};
for (const [key, { def }] of found) {
  if (!def.schema || typeof def.schema.safeParse !== 'function') continue;
  let js: any; try { js = z.toJSONSchema(def.schema, { unrepresentable: 'any', io: 'input' }); } catch { continue; }
  const seen = new Set<string>(); const samples: unknown[] = []; let generated = 0;
  for (const mode of ['min', 'full'] as const) for (let v = 0; v < 14; v++) {
    let s: unknown; try { s = gen(js, mode, v); } catch { continue; }
    const text = JSON.stringify(s); if (text === undefined || seen.has(text)) continue; seen.add(text); generated++;
    if (def.schema.safeParse(s).success) samples.push(s);
  }
  result[key] = { generated, accepted: samples.length, samples };
}
writeFileSync(out, JSON.stringify(result));
const n = Object.values(result);
console.log(`${n.length} schema defs; generated ${n.reduce((a, b) => a + b.generated, 0)}; accepted by this tree ${n.reduce((a, b) => a + b.accepted, 0)}; zero-accepted ${n.filter(x => x.accepted === 0).length}`);
