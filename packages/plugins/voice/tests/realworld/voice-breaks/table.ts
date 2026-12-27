/** Reads the `breaks-*.jsonl` files given as arguments and prints one row per run and one per cell (medians). `bun table.ts <files...>` */
import { readFileSync } from 'node:fs';

type Row = Record<string, unknown>;
const rows: Row[] = process.argv.slice(2).flatMap(path =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as Row),
);
const num = (row: Row, key: string): number | undefined =>
  typeof row[key] === 'number' ? (row[key] as number) : undefined;
const median = (values: (number | undefined)[]): string => {
  const sorted = values.filter((v): v is number => v !== undefined).sort((a, b) => a - b);
  if (sorted.length === 0) return '-';
  const mid = sorted.length >> 1;
  return String(
    Math.round(
      ((sorted.length % 2 === 1
        ? sorted[mid]
        : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2) as number) * 10,
    ) / 10,
  );
};
const cells = [...new Set(rows.map(row => String(row.cell)))];
const fields = [
  'firstSoundAfterTextMs',
  'firstSoundAfterSpeakMs',
  'gapCount',
  'gapsPerMinute',
  'longestGapMs',
  'gapTotalMs',
  'workPerSecond',
  'speechSeconds',
  'playedSpanS',
];
console.log(['cell', 'n', 'ok', 'engine', 'load0', ...fields, 'stallsMs', 'longestStallMs'].join('|'));
for (const cell of cells) {
  const mine = rows.filter(row => row.cell === cell);
  const ok = mine.filter(row => row.failed === undefined);
  const stalls = ok.map(row => (row.clockStalls as { totalMs: number } | undefined)?.totalMs);
  const longest = ok.map(row => (row.clockStalls as { longestMs: number } | undefined)?.longestMs);
  console.log(
    [
      cell,
      mine.length,
      ok.length,
      String(ok[0]?.engine),
      median(ok.map(row => (row.loadStart as number[] | undefined)?.[0])),
      ...fields.map(key => median(ok.map(row => num(row, key)))),
      median(stalls),
      median(longest),
    ].join('|'),
  );
  for (const row of mine.filter(r => r.failed !== undefined))
    console.log(`  FAILED run ${String(row.run)}: ${String(row.failed).slice(0, 200)}`);
}
