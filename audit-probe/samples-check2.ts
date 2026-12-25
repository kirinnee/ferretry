import { readFileSync, writeFileSync } from 'node:fs';
import { collect } from './collect.ts';
const root = process.argv[2] as string, samplesFile = process.argv[3] as string, out = process.argv[4] as string;
const samples = JSON.parse(readFileSync(samplesFile, 'utf8')) as Record<string, { accepted: number; samples: unknown[] }>;
const { found } = await collect(root);
const lines: string[] = []; const seen = new Set<string>();
for (const [key, { def }] of found) {
  const s = samples[key]; if (!s || !def.schema?.safeParse) continue; seen.add(key);
  let rejected = 0; const why = new Set<string>();
  for (const sample of s.samples) { const r = def.schema.safeParse(sample); if (!r.success) { rejected++; for (const i of r.error.issues.slice(0, 2)) why.add(`${i.path.join('.')}: ${i.code} ${i.message.slice(0, 90)}`); } }
  lines.push(`${rejected ? 'REJECT' : 'ok    '} ${key} samples=${s.accepted} rejected=${rejected}${rejected ? ' :: ' + [...why].slice(0, 4).join(' | ') : ''}`);
}
for (const key of Object.keys(samples)) if (!seen.has(key)) lines.push(`GONE   ${key} samples=${samples[key]!.accepted}`);
writeFileSync(out, lines.join('\n') + '\n');
console.log(`${lines.filter(l => l.startsWith('REJECT')).length} reject; ${lines.filter(l => l.startsWith('ok')).length} ok; ${lines.filter(l => l.startsWith('GONE')).length} gone-or-renamed`);
