#!/usr/bin/env bun
/** EXPERIMENT ONLY: print the integration tier as work units, longest first. units.ts <seconds.tsv> <visual|rest|all> [package-whole|file] */
import { readFileSync } from 'node:fs';
const [table, which = 'all', shape = 'package'] = Bun.argv.slice(2);
const seconds = new Map(
  readFileSync(table!, 'utf8')
    .split('\n')
    .filter(l => l.startsWith('int\t'))
    .map(l => {
      const [, s, f] = l.split('\t');
      return [f!, Number(s)];
    }),
);
const files = [...new Bun.Glob('packages/**/tests/integration/**/*.test.{ts,tsx}').scanSync({ onlyFiles: true })]
  .filter(f => !f.includes('node_modules') && !/\/tests\/(sit|realworld|perf|unit)\//.test(f))
  .sort();
const unitOf = (f: string) =>
  /\.visual\.test\./.test(f) || shape === 'file' ? f : (/^packages\/(?:core\/|plugins\/)?[^/]+/.exec(f)?.[0] ?? f);
const units = new Map<string, string[]>();
for (const f of files) {
  const visual = /\.visual\.test\./.test(f);
  if ((which === 'visual' && !visual) || (which === 'rest' && visual)) continue;
  units.set(unitOf(f), [...(units.get(unitOf(f)) ?? []), f]);
}
const weight = (list: string[]) => list.reduce((s, f) => s + (seconds.get(f) ?? 5), 0);
for (const [id, list] of [...units].sort((a, b) => weight(b[1]) - weight(a[1])))
  console.log(JSON.stringify({ id, files: list }));
