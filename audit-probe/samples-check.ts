// Phase 2 (run in the NEW tree): parse the OLD-accepted samples with the NEW schema; report every rejection.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
const root = process.argv[2] as string, samplesFile = process.argv[3] as string, out = process.argv[4] as string;
const samples = JSON.parse(readFileSync(samplesFile, 'utf8')) as Record<string, { name: string; accepted: number; samples: unknown[] }>;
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
const seenKeys = new Set<string>(); const lines: string[] = [];
for (const file of files.sort()) {
  const mod = (await import(file).catch(() => ({}))) as Record<string, unknown>;
  for (const [exp, value] of Object.entries(mod)) {
    (Array.isArray(value) ? value : [value]).forEach((def: any, i: number) => {
      if (!def || typeof def !== 'object' || (def.kind !== 'state' && def.kind !== 'config') || !def.schema?.safeParse) return;
      const key = `${relative(root, file)}#${exp}${Array.isArray(value) ? `[${i}]` : ''}`;
      const s = samples[key]; if (!s) return; seenKeys.add(key);
      let rejected = 0; const why = new Set<string>();
      for (const sample of s.samples) {
        const r = def.schema.safeParse(sample);
        if (!r.success) { rejected++; for (const issue of r.error.issues.slice(0, 2)) why.add(`${issue.path.join('.')}: ${issue.code} ${issue.message.slice(0, 90)}`); }
      }
      lines.push(`${rejected > 0 ? 'REJECT' : 'ok    '} ${key} samples=${s.accepted} rejected=${rejected}${rejected ? ' :: ' + [...why].slice(0, 4).join(' | ') : ''}`);
    });
  }
}
for (const key of Object.keys(samples)) if (!seenKeys.has(key)) lines.push(`GONE   ${key} (no schema def at this path in the new tree) samples=${samples[key]!.accepted}`);
writeFileSync(out, lines.join('\n') + '\n');
console.log(`${lines.filter(l => l.startsWith('REJECT')).length} defs reject OLD-valid samples; ${lines.filter(l => l.startsWith('ok')).length} ok; ${lines.filter(l => l.startsWith('GONE')).length} gone`);
