/**
 * THE WARM-RETURN TABLE of `RESULTS.md`: one row per profile and per N (new messages written while the page was closed), each
 * cell "median / worst (runs)" from `formatCell`, so a failed run says why in the cell it failed. Usage:
 * `bun warm-tables.ts <results.json>`.
 */
import { readFileSync } from 'node:fs';
import { type Cell, escapeCell, formatCell, type ProfileResults } from './results.ts';
import { WARM_COUNTS } from './warm-return.ts';

const PROFILES = ['clean', 'A', 'B'] as const;

const COLUMNS = (count: number): readonly (readonly [header: string, key: string])[] => [
  ['Held chat drawn', `warmPaintN${count}`],
  ['From the held copy?', `warmFromN${count}`],
  ['LAST new message drawn', `warmLastN${count}`],
  ['Bytes to phone when it showed (delivered)', `warmDeliveredN${count}`],
  ['… offered', `warmOfferedN${count}`],
  ['Bytes until quiet (delivered)', `warmQuietDeliveredN${count}`],
];

/** The headline table: every profile × N, in one place. */
export const renderWarmTable = (run: Readonly<Record<string, ProfileResults>>): string => {
  const headers = ['Profile', 'New messages', ...COLUMNS(1).map(([header]) => header)];
  const lines = [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const profile of PROFILES) {
    const cells = run[profile];
    if (cells === undefined) continue;
    for (const count of WARM_COUNTS) {
      const row = [
        profile,
        String(count),
        ...COLUMNS(count).map(([, key]) => formatCell(cells[key] as Cell | undefined)),
      ];
      lines.push(`| ${row.map(escapeCell).join(' | ')} |`);
    }
  }
  return `${lines.join('\n')}\n`;
};

/** The routes under each row: which route spent the bytes (top eight by bytes, as the daemon's meter saw them). */
export const renderWarmRoutes = (run: Readonly<Record<string, ProfileResults>>): string => {
  const lines = [
    '| Profile | New messages | Answer bytes by route until the last message showed | … until the link was quiet | The page’s sockets to the daemon when it ended | The first routes answered, in order |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const profile of PROFILES) {
    const cells = run[profile];
    if (cells === undefined) continue;
    for (const count of WARM_COUNTS) {
      const row = [
        profile,
        String(count),
        formatCell(cells[`warmRoutesN${count}`] as Cell | undefined),
        formatCell(cells[`warmQuietRoutesN${count}`] as Cell | undefined),
        formatCell(cells[`warmSocketsN${count}`] as Cell | undefined),
        formatCell(cells[`warmOrderN${count}`] as Cell | undefined),
      ];
      lines.push(`| ${row.map(escapeCell).join(' | ')} |`);
    }
  }
  return `${lines.join('\n')}\n`;
};

if (import.meta.main) {
  const path = process.argv[2];
  if (path === undefined) throw new Error('usage: bun warm-tables.ts <results.json>');
  const run = JSON.parse(readFileSync(path, 'utf8')) as Record<string, ProfileResults>;
  process.stdout.write(`${renderWarmTable(run)}\n${renderWarmRoutes(run)}`);
}
