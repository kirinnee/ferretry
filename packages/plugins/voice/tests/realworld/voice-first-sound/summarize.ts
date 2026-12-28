/** Medians and p90 by cell of the first-sound rig's jsonl rows: `bun summarize.ts <file...>`. */
import { readFileSync } from 'node:fs';

const rows = process.argv.slice(2).flatMap(file =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(l => l.startsWith('{'))
    .map(l => JSON.parse(l) as Record<string, unknown>),
);
const q = (xs: number[], p: number): number | undefined => {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const cols = [
  'a_lineToCallMs',
  'b_callMs',
  'b_hostSynthMs',
  'c_encodeMs',
  'd_toFirstUnitMs',
  'totalMs',
  'firstPieceWords',
  'gapMs',
  'ticksMissing',
  'hearTotalMs',
  'endNoticedMs',
  'wordsReadyMs',
  'replyFirstSoundMs',
] as const;
const cells = [...new Set(rows.filter(r => r.kind === 'trial').map(r => `${r.tag}|${r.cpus}|${r.cell}`))];
console.log(`SUMMARY|cell (tag|cpus|cell)|n ok|${cols.map(c => `${c} med/p90`).join('|')}`);
for (const cell of cells) {
  const mine = rows.filter(r => r.kind === 'trial' && `${r.tag}|${r.cpus}|${r.cell}` === cell);
  const ok = mine.filter(r => r.ok === true);
  const cellsOut = cols.map(c => {
    const xs = ok.map(r => r[c]).filter((x): x is number => typeof x === 'number');
    return `${q(xs, 0.5) ?? '-'}/${q(xs, 0.9) ?? '-'}`;
  });
  console.log(`SUMMARY|${cell}|${ok.length}/${mine.length}|${cellsOut.join('|')}`);
}
