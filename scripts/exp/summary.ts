#!/usr/bin/env bun
/** EXPERIMENT ONLY: summarise one or more steal.ts results.jsonl files. */
import { readFileSync } from 'node:fs';
type Cell = { n: number; ms: number; asked?: number };
type Row = {
  variant: string;
  unit: string;
  exit: number;
  wall: number;
  cpu: number;
  tests: number;
  failed: number;
  testSeconds: number;
  failures: string[];
  profile: null | { wall: number; rpcBusy: number; rpc: Record<string, Cell>; other: Record<string, Cell> };
};
const rows = Bun.argv
  .slice(2)
  .filter(a => !a.startsWith('--'))
  .flatMap(file =>
    readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as Row),
  );
const variants = [...new Set(rows.map(row => row.variant))];
const by = new Map(rows.map(row => [`${row.variant}|${row.unit}`, row]));
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
console.log('variant\tunits\tgreen\tred\tsum wall s\tsum cpu s\tsum test s\tlongest unit s');
for (const variant of variants) {
  const mine = rows.filter(row => row.variant === variant);
  console.log(
    [
      variant,
      mine.length,
      mine.filter(r => r.exit === 0).length,
      mine.filter(r => r.exit !== 0).length,
      sum(mine.map(r => r.wall)).toFixed(0),
      sum(mine.map(r => r.cpu)).toFixed(0),
      sum(mine.map(r => r.testSeconds)).toFixed(0),
      Math.max(...mine.map(r => r.wall)).toFixed(0),
    ].join('\t'),
  );
}
const [first, ...rest] = variants;
for (const variant of rest) {
  const pairs = rows
    .filter(r => r.variant === first && r.exit === 0)
    .map(r => [r, by.get(`${variant}|${r.unit}`)] as const)
    .filter((p): p is readonly [Row, Row] => p[1] !== undefined);
  const both = pairs.filter(([, b]) => b.exit === 0);
  const broke = pairs.filter(([, b]) => b.exit !== 0);
  const before = sum(both.map(([a]) => a.wall));
  const after = sum(both.map(([, b]) => b.wall));
  console.log(
    `\n${variant} vs ${first}: ${both.length} units green in both: ${before.toFixed(0)} -> ${after.toFixed(0)} s wall (${(100 * (after / before - 1)).toFixed(0)}%), cpu ${sum(both.map(([a]) => a.cpu)).toFixed(0)} -> ${sum(both.map(([, b]) => b.cpu)).toFixed(0)}; ${broke.length} units green before, red after (worth ${sum(broke.map(([a]) => a.wall)).toFixed(0)} s)`,
  );
  // keep-today for the red ones
  console.log(
    `  net if red ones keep today's way: ${sum(pairs.map(([a]) => a.wall)).toFixed(0)} -> ${sum(pairs.map(([a, b]) => (b.exit === 0 ? Math.min(b.wall, a.wall) : a.wall))).toFixed(0)} s`,
  );
  for (const [a, b] of broke.sort((x, y) => y[0].wall - x[0].wall).slice(0, Number(process.env.SHOW ?? 12)))
    console.log(
      `  red ${a.wall}s ${a.unit.replace('packages/', '').replace('tests/integration/', '')} :: ${b.failed} failed: ${b.failures.slice(0, 2).join(' | ').slice(0, 140)}`,
    );
}
for (const variant of variants) {
  const cells: Record<string, Cell> = {};
  let wall = 0;
  let busy = 0;
  let process_ = 0;
  for (const row of rows.filter(r => r.variant === variant)) {
    if (row.profile === null) continue;
    wall += row.profile.wall;
    busy += row.profile.rpcBusy;
    process_ += row.wall * 1000 - row.profile.wall;
    for (const [key, cell] of [
      ...Object.entries(row.profile.rpc),
      ...Object.entries(row.profile.other).map(([k, c]) => [`+${k}`, c] as const),
    ]) {
      const into = (cells[key] ??= { n: 0, ms: 0, asked: 0 });
      into.n += cell.n;
      into.ms += cell.ms;
      into.asked = (into.asked ?? 0) + (cell.asked ?? 0);
    }
  }
  console.log(
    `\nPROFILE ${variant}: in-process wall ${(wall / 1000).toFixed(0)} s, protocol busy ${(busy / 1000).toFixed(0)} s, outside the test process ${(process_ / 1000).toFixed(0)} s`,
  );
  for (const [key, cell] of Object.entries(cells)
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, Number(process.env.TOP ?? 24)))
    console.log(
      `  ${(cell.ms / 1000).toFixed(0).padStart(7)} s  ${((100 * cell.ms) / wall).toFixed(1).padStart(5)}%  n=${String(cell.n).padStart(7)}  mean ${(cell.ms / cell.n).toFixed(1)} ms  ${key}${cell.asked ? ` (asked ${(cell.asked / 1000).toFixed(0)} s)` : ''}`,
    );
}
