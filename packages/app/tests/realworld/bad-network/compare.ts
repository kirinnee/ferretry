/**
 * BEFORE / AFTER TABLES (F7974, PR 11). Reads the committed BEFORE evidence and the AFTER run, and writes one table per
 * profile: every row says which file its BEFORE cell came from. Usage: `bun compare.ts <after-results.json> [<overlay.json>...]`
 * (an overlay is a narrower re-run: its cells replace or add to AFTER's, keyed `profile.key`, and the file is named in the table).
 */
import { readFileSync } from 'node:fs';
import { type Cell, cellCount, escapeCell, formatCell, METRICS, type ProfileResults } from './results.ts';

type Run = Record<string, ProfileResults>;
const load = (path: string): Run => JSON.parse(readFileSync(path, 'utf8')) as Run;
/** One loaded evidence file: its concrete basename (what a row prints as its source, never a glob) and what it holds. */
interface Evidence {
  readonly source: string;
  readonly run: Run;
}
const evidence = (name: string, note = ''): Evidence => ({
  source: note === '' ? name : `${name} (${note})`,
  run: load(new URL(`./evidence/${name}`, import.meta.url).pathname),
});
const firstRun = evidence('before-results.json', 'first run, 90 s cold-open cap');
const first = firstRun.run;
const remeasured = [
  evidence('remeasure-r2-ab-results.json', 'cap from the link: A 142 s, B 709 s'),
  evidence('remeasure-r2-clean-results.json'),
];
const FIRST = firstRun.source;
/** The first run counted bytes OFFERED only; the delivered rows exist only in the re-measure. */
const FIRST_BYTES: Readonly<Record<string, string>> = {
  offeredSiteDown: 'bytesSiteDown',
  offeredSiteUp: 'bytesSiteUp',
  offeredDaemonDown: 'bytesDaemonDown',
  offeredDaemonUp: 'bytesDaemonUp',
};

/** The first run's quiet-run "0" on A and B was read with no live session up; RESULTS.md says so, and so does this table. */
const NO_LIVE_SESSION =
  'unmeasurable: the first run read the drop log without proving a live session (its "0" and "no drops" are not a result)';

/**
 * Question 3a only holds the runs that got as far as the answer step. The others failed before it (3b names why), and
 * those are said here too, so the cell is not read as five runs that saw "applied 0×".
 */
const withUnreached = (profile: string, key: string, cell: Cell): string => {
  const shown = formatCell(cell);
  if (key !== 'answerBeforeApplied' || cell.values.length === 0) return shown;
  const never = (first[profile]?.answerBeforeSettle?.failures ?? []).filter(reason =>
    reason.startsWith('no readable agenda'),
  ).length;
  return never === 0
    ? shown
    : `${shown} (${cell.values.length} runs observed it); ${never} attempts never reached the step (no readable agenda in 90 s, see 3b)`;
};

/** One BEFORE cell and the file it came from; never blank. */
const baseline = (profile: string, key: string): { text: string; source: string } => {
  if (profile !== 'clean' && (key === 'falseDrops4408' || key === 'quietDrops'))
    return { text: NO_LIVE_SESSION, source: FIRST };
  for (const { run, source } of remeasured) {
    const cell: Cell | undefined = run[profile]?.[key];
    if (cell !== undefined) return { text: formatCell(cell), source };
  }
  // The first run's byte cells were OFFERED bytes: they answer the offered rows, never the delivered ones.
  const cell = key.startsWith('bytes') ? undefined : first[profile]?.[FIRST_BYTES[key] ?? key];
  if (cell !== undefined) return { text: withUnreached(profile, key, cell), source: FIRST };
  return { text: 'not measured on the base (the first run did not record it here)', source: '-' };
};

/** The tables for a whole AFTER run; each overlay is a narrower re-run (`path` is only named in the closing comment). */
export const renderComparison = (
  after: Run,
  overlays: readonly { readonly path: string; readonly run: Run }[] = [],
): string => {
  const overlayNotes: string[] = [];
  for (const { path, run: overlay } of overlays) {
    for (const [profile, cells] of Object.entries(overlay))
      for (const [key, cell] of Object.entries(cells)) {
        // A long-window re-run is its own row; any other overlay cell fills a gap the main run could not.
        const target = key === 'boardReads' ? 'boardReadsLong' : key === 'boardSessions' ? 'boardSessionsLong' : key;
        if (
          target === key &&
          after[profile]?.[key] !== undefined &&
          !(after[profile]?.[key]?.values.length === 0 && cell.values.length > 0)
        )
          continue;
        after[profile] ??= {};
        (after[profile] as ProfileResults)[target] = cell;
        overlayNotes.push(`${profile}.${target} <- ${path.split('/').slice(-2).join('/')}`);
      }
  }
  const TITLES: Readonly<Record<string, string>> = {
    clean: 'Clean control (0 ms RTT, unlimited, no loss)',
    A: 'Profile A (800 ms RTT, 256 kbps each way, 3% loss)',
    B: 'Profile B (2,000 ms RTT, 64 kbps each way, 10% loss)',
  };
  const out: string[] = [];
  for (const profile of ['clean', 'A', 'B']) {
    const rows = METRICS.filter(
      ([key]) => after[profile]?.[key] !== undefined || first[profile]?.[key] !== undefined || key in FIRST_BYTES,
    )
      .filter(([key]) => !key.endsWith('Long') || after[profile]?.[key] !== undefined)
      .map(([key, label]) => {
        const before = baseline(profile, key);
        const shown = formatCell(after[profile]?.[key]);
        // A cell nobody filled: the run never reached it. For 3a that is "no run got far enough", as on the base.
        const never =
          key === 'answerBeforeApplied'
            ? 'no run got that far (the agenda never opened; see 3b)'
            : 'not run (see Known gaps)';
        const row = `| ${[`${label} (M)`, before.text, before.source, shown === 'not run' ? never : shown].map(escapeCell).join(' | ')} |`;
        // A `|` inside a value that slipped past the escape would shift every cell after it: refuse to write such a table.
        if (cellCount(row) !== 4)
          throw new Error(`row ${key} of profile ${profile} has ${cellCount(row)} cells, not 4`);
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
  return `${out.join('\n')}\n<!-- overlays: ${overlayNotes.join('; ') || 'none'} -->\n`;
};

if (import.meta.main) {
  const [afterPath, ...overlayPaths] = process.argv.slice(2);
  if (afterPath === undefined) throw new Error('usage: bun compare.ts <after-results.json> [<overlay.json>...]');
  process.stdout.write(
    renderComparison(
      load(afterPath),
      overlayPaths.map(path => ({ path, run: load(path) })),
    ),
  );
}
