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
  ['Drawn conversation confirmed current by sync', `warmTailN${count}`],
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

/** One text cell's value for run `index` (the reason, if that run failed to produce one). */
const runText = (cell: Cell | undefined, index: number): string =>
  String(cell?.values[index] ?? cell?.failures[index - (cell?.values.length ?? 0)] ?? 'not recorded');

/**
 * What each RUN did, as lists (a route table would be a wall): per profile and N, per run, the answer bytes by route until the last
 * message showed and until the link was quiet, the page's sockets, and the routes in the order the daemon first answered them.
 */
export const renderWarmRoutes = (run: Readonly<Record<string, ProfileResults>>): string => {
  const out: string[] = [];
  for (const profile of PROFILES) {
    const cells = run[profile];
    if (cells === undefined) continue;
    for (const count of WARM_COUNTS) {
      out.push(`#### Profile ${profile}, ${count} new message${count === 1 ? '' : 's'}\n`);
      const runs = Math.max(
        cells[`warmRoutesN${count}`]?.values.length ?? 0,
        cells[`warmSocketsN${count}`]?.values.length ?? 0,
      );
      for (let index = 0; index < runs; index += 1) {
        out.push(
          `- **Run ${index + 1}.** By route, until the last message showed: ${runText(cells[`warmRoutesN${count}`], index)}. Until quiet: ${runText(cells[`warmQuietRoutesN${count}`], index)}. Sockets: ${runText(cells[`warmSocketsN${count}`], index)}. In the order the daemon first answered them: ${runText(cells[`warmOrderN${count}`], index)}.`,
        );
      }
      if (runs === 0) out.push('- No run got far enough to record its routes.');
      out.push('');
    }
  }
  return `${out.join('\n')}\n`;
};

if (import.meta.main) {
  const path = process.argv[2];
  if (path === undefined) throw new Error('usage: bun warm-tables.ts <results.json>');
  const run = JSON.parse(readFileSync(path, 'utf8')) as Record<string, ProfileResults>;
  process.stdout.write(`${renderWarmTable(run)}\n${renderWarmRoutes(run)}`);
}
