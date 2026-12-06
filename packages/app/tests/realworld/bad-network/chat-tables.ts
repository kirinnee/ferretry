/**
 * THE CHAT TABLES of `RESULTS.md` (F8056/F8057, PR 1): one table per profile, every row naming the evidence file it was measured
 * in. Usage: `bun chat-tables.ts <results.json> <evidence file name>` writes the BEFORE-only tables (the AFTER cell says "PR 6");
 * `bun chat-tables.ts --compare <profile>=<before.json>:<name>... --after <profile>=<after.json>:<name>...` writes BEFORE, AFTER,
 * the ratio of the medians and a better / same / worse word (PR 6).
 */
import { readFileSync } from 'node:fs';
import { CHAT_METRICS, type Cell, cellCount, escapeCell, formatCell, median, type ProfileResults } from './results.ts';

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

/** The median of a cell's numbers, or undefined when it has none (a text cell, or every run failed). */
const medianOf = (cell: Cell | undefined): number | undefined => {
  if (cell === undefined || cell.kind === 'text') return undefined;
  const numbers = cell.values.filter((value): value is number => typeof value === 'number');
  return numbers.length === 0 ? undefined : median(numbers);
};

/**
 * AFTER / BEFORE of two medians, and the plain word for it (lower is better in every numeric row). Below 0.9 is "better",
 * above 1.1 "worse", between them "same"; a median of zero or less (a time before the signal was back, or "never gone") has no
 * ratio and no word, except that two zeros are "same".
 */
export const compareCells = (before: Cell | undefined, after: Cell | undefined): { ratio: string; word: string } => {
  const b = medianOf(before);
  const a = medianOf(after);
  if (b === undefined || a === undefined) return { ratio: '-', word: '-' };
  if (b === 0 && a === 0) return { ratio: '-', word: 'same' };
  if (b <= 0 || a < 0) return { ratio: '-', word: '-' };
  const ratio = a / b;
  return {
    ratio: `${ratio < 0.1 ? ratio.toFixed(3) : ratio.toFixed(2)}×`,
    word: ratio < 0.9 ? 'better' : ratio > 1.1 ? 'worse' : 'same',
  };
};

/** The chat tables with both columns: BEFORE and AFTER cells, each naming its evidence file, and the AFTER ÷ BEFORE of the medians. */
export const renderChatCompare = (
  before: Readonly<Record<string, ProfileResults>>,
  beforeSource: Readonly<Record<string, string>>,
  after: Readonly<Record<string, ProfileResults>>,
  afterSource: Readonly<Record<string, string>>,
): string => {
  const out: string[] = [];
  for (const profile of ['clean', 'A', 'B']) {
    const a = after[profile];
    if (a === undefined) continue;
    const b = before[profile];
    const rows = CHAT_METRICS.filter(([key]) => a[key] !== undefined || b?.[key] !== undefined).map(([key, label]) => {
      const verdict = compareCells(b?.[key], a[key]);
      const cells = [
        `${label} (M)`,
        b?.[key] === undefined ? 'not measured in BEFORE' : formatCell(b[key]),
        formatCell(a[key]),
        verdict.ratio,
        verdict.word,
      ];
      const row = `| ${cells.map(escapeCell).join(' | ')} |`;
      if (cellCount(row) !== 5) throw new Error(`row ${key} of profile ${profile} has ${cellCount(row)} cells, not 5`);
      return row;
    });
    out.push(
      `### ${TITLES[profile]}\n`,
      `BEFORE: ${beforeSource[profile] ?? 'none'}. AFTER: ${afterSource[profile] ?? 'none'}.\n`,
      '| Measurement | BEFORE | AFTER | AFTER ÷ BEFORE (medians) | Better / same / worse |',
      '| --- | --- | --- | --- | --- |',
      ...rows,
      '',
    );
  }
  return `${out.join('\n')}\n`;
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const read = (path: string): Record<string, ProfileResults> =>
    JSON.parse(readFileSync(path, 'utf8')) as Record<string, ProfileResults>;
  if (args[0] === '--compare') {
    // --compare <profile>=<before.json>:<before name> ... --after <profile>=<after.json>:<after name> ...
    const split = args.indexOf('--after');
    const load = (items: string[]): { run: Record<string, ProfileResults>; names: Record<string, string> } => {
      const run: Record<string, ProfileResults> = {};
      const names: Record<string, string> = {};
      for (const item of items) {
        const [profile, rest] = item.split('=');
        const [path, name] = (rest ?? '').split(':');
        if (profile === undefined || path === undefined || name === undefined) throw new Error(`bad item ${item}`);
        const file = read(path);
        const cells = file[profile];
        if (cells === undefined) throw new Error(`${path} has no profile ${profile}`);
        run[profile] = cells;
        names[profile] = name;
      }
      return { run, names };
    };
    if (split < 0)
      throw new Error(
        'usage: bun chat-tables.ts --compare <profile>=<before.json>:<name>... --after <profile>=<after.json>:<name>...',
      );
    const b = load(args.slice(1, split));
    const a = load(args.slice(split + 1));
    process.stdout.write(renderChatCompare(b.run, b.names, a.run, a.names));
  } else {
    const [path, source] = args;
    if (path === undefined || source === undefined)
      throw new Error('usage: bun chat-tables.ts <results.json> <evidence file name>');
    process.stdout.write(renderChatTables(read(path), source));
  }
}
