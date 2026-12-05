/**
 * THE CHAT TABLES of `RESULTS.md` (F8056/F8057, PR 1): one table per profile, every row naming the evidence file it was measured
 * in, the AFTER cell left for the PR that changes the app (PR 6 re-runs this same rig). Usage:
 * `bun chat-tables.ts <results.json> <evidence file name>` writes the tables to stdout.
 */
import { readFileSync } from 'node:fs';
import { CHAT_METRICS, cellCount, escapeCell, formatCell, type ProfileResults } from './results.ts';

const TITLES: Readonly<Record<string, string>> = {
  clean: 'Clean control (0 ms RTT, unlimited, no loss)',
  A: 'Profile A (800 ms RTT, 256 kbps each way, 3% loss)',
  B: 'Profile B (2,000 ms RTT, 64 kbps each way, 10% loss)',
};

/** The tables for a whole chat run. `source` is the evidence file every BEFORE cell comes from. */
export const renderChatTables = (run: Readonly<Record<string, ProfileResults>>, source: string): string => {
  const out: string[] = [];
  for (const profile of ['clean', 'A', 'B']) {
    const cells = run[profile];
    if (cells === undefined) continue;
    const rows = CHAT_METRICS.filter(([key]) => cells[key] !== undefined).map(([key, label]) => {
      const row = `| ${[`${label} (M)`, formatCell(cells[key]), source, 'PR 6'].map(escapeCell).join(' | ')} |`;
      // A `|` inside a value that slipped past the escape would shift every cell after it: refuse to write such a table.
      if (cellCount(row) !== 4) throw new Error(`row ${key} of profile ${profile} has ${cellCount(row)} cells, not 4`);
      return row;
    });
    out.push(
      `### ${TITLES[profile]}\n`,
      '| Measurement | BEFORE | BEFORE came from | AFTER |',
      '| --- | --- | --- | --- |',
      ...rows,
      '',
    );
  }
  return `${out.join('\n')}\n`;
};

if (import.meta.main) {
  const [path, source] = process.argv.slice(2);
  if (path === undefined || source === undefined)
    throw new Error('usage: bun chat-tables.ts <results.json> <evidence file name>');
  process.stdout.write(
    renderChatTables(JSON.parse(readFileSync(path, 'utf8')) as Record<string, ProfileResults>, source),
  );
}
