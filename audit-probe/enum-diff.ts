// Text-only: every `as const` string list and z.enum([...]) in non-test sources, old vs new tree; prints removals/additions.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
const [oldRoot, newRoot] = [process.argv[2] as string, process.argv[3] as string];
const skip = new Set(['node_modules', '.git', 'tests', 'dist', 'coverage', '.worktrees', 'examples', 'public']);
function* walk(dir: string): Generator<string> {
  for (const n of readdirSync(dir)) { if (skip.has(n)) continue; const p = join(dir, n); if (statSync(p).isDirectory()) yield* walk(p); else if (/\.(ts|tsx)$/.test(n) && !/\.(test|d)\.tsx?$/.test(n)) yield p; }
}
function lists(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const strip = (s: string) => s.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const items = (body: string): string[] => [...strip(body).matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map(m => m[1] ?? m[2] ?? '');
  let n = 0;
  for (const m of text.matchAll(/(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*(?::[^=]+)?=\s*\[([^\]\[]*)\]\s*as\s+const/g)) out.set(`const ${m[1]}`, items(m[2] as string));
  for (const m of text.matchAll(/z\s*\.\s*enum\(\s*\[([^\]\[]*)\]/g)) { const before = text.slice(Math.max(0, m.index! - 120), m.index!); const name = /([A-Za-z0-9_]+)\s*(?::[^=]+)?=\s*(?:z\s*\.\s*[a-z]+\([^)]*\)\s*\.)?\s*$/.exec(before)?.[1] ?? /([A-Za-z0-9_]+)\s*:\s*$/.exec(before)?.[1] ?? `enum#${n}`; out.set(`z.enum ${name}${out.has(`z.enum ${name}`) ? `#${n}` : ''}`, items(m[1] as string)); n++; }
  return out;
}
const rows: string[] = [];
for (const f of walk(join(newRoot, 'packages'))) {
  const rel = relative(newRoot, f); const of = join(oldRoot, rel);
  if (!existsSync(of)) continue;
  const a = lists(readFileSync(of, 'utf8')), b = lists(readFileSync(f, 'utf8'));
  for (const [k, ol] of a) {
    const nl = b.get(k); if (!nl) { if (ol.length) rows.push(`GONE  ${rel} :: ${k} [${ol.length}]`); continue; }
    const os = new Set(ol), ns = new Set(nl); const removed = ol.filter(x => !ns.has(x)), added = nl.filter(x => !os.has(x));
    if (removed.length || added.length) rows.push(`${removed.length ? 'NARROW' : 'widen '} ${rel} :: ${k} removed=[${removed.slice(0, 8)}] added=[${added.slice(0, 8)}]`);
  }
}
console.log(rows.length + ' changed lists');
console.log(rows.sort().join('\n'));
