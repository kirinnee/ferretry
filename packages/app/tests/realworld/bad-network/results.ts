/**
 * WHAT A RUN WRITES DOWN, and how it reads. Every number is MEASURED (M): a cell holds each run's own value, and a run that
 * failed holds the REASON it failed, never a blank. The median and the worst are computed here, so a table is always the
 * data under it.
 */
export type CellKind = 'ms' | 'bytes' | 'count' | 'text';

export interface Cell {
  readonly kind: CellKind;
  /** One value per run that produced one (a text cell holds what was seen). */
  readonly values: readonly (number | string)[];
  /** One reason per run that failed. */
  readonly failures: readonly string[];
}

export const emptyCell = (kind: CellKind): { kind: CellKind; values: (number | string)[]; failures: string[] } => ({
  kind,
  values: [],
  failures: [],
});

/** One profile's cells by metric key. */
export type ProfileResults = Record<string, Cell>;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

const group = (value: number): string => Math.round(value).toLocaleString('en-US');

const show = (kind: CellKind, value: number): string =>
  kind === 'ms' ? `${group(value)} ms` : kind === 'bytes' ? `${group(value / 1024)} KB` : group(value);

/** Item ids (`^A12`) differ run to run and say nothing; runs that saw the same thing group together. */
const plain = (text: string): string => text.replace(/\^A\d+/g, '^A#');

/** The distinct failure reasons with how many runs gave each. */
const reasons = (failures: readonly string[]): string => {
  const counts = new Map<string, number>();
  for (const reason of failures.map(plain)) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts].map(([reason, n]) => (n > 1 ? `${reason} ×${n}` : reason)).join('; ');
};

/** A value inside a Markdown table cell: a `|` would end the cell, so it is escaped; a line break would end the row. */
export const escapeCell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** How many cells a rendered table row has (unescaped `|` split them). */
export const cellCount = (row: string): number => row.split(/(?<!\\)\|/).length - 2;

/** A cell as a table entry: "median / worst (n runs)", "failed (reason)", or both. */
export const formatCell = (cell: Cell | undefined): string => {
  if (cell === undefined) return 'not run';
  const runs = cell.values.length + cell.failures.length;
  if (cell.kind === 'text') {
    const counts = new Map<string, number>();
    for (const value of cell.values.map(entry => plain(String(entry)))) counts.set(value, (counts.get(value) ?? 0) + 1);
    const seen = [...counts].map(([text, n]) => (counts.size > 1 || n > 1 ? `${text} ×${n}` : text)).join('; ');
    return (
      [seen, cell.failures.length > 0 ? `failed (${reasons(cell.failures)})` : ''].filter(Boolean).join('; ') ||
      'no run got that far'
    );
  }
  const numbers = cell.values.filter((value): value is number => typeof value === 'number');
  if (numbers.length === 0) return runs === 0 ? 'not run' : `failed (${reasons(cell.failures)})`;
  const worst = Math.max(...numbers);
  const head = `${show(cell.kind, median(numbers))} median / ${show(cell.kind, worst)} worst`;
  return cell.failures.length === 0
    ? `${head} (${numbers.length} runs)`
    : `${head} (${numbers.length} of ${runs} runs); ${cell.failures.length} failed (${reasons(cell.failures)})`;
};

/** Every metric, in table order: key, what the row says. */
export const METRICS: readonly (readonly [key: string, label: string])[] = [
  ['openCurrent', '1a Cold open to a readable agenda (worker installed, release current)'],
  ['openDue', '1b First open after 10 min (the release check is due)'],
  ['offlineShell', '1c Offline: the app shell paints'],
  ['openOffline', '1d Offline: an agenda is readable (a visible row with text)'],
  ['openOfflineMarker', '1d′ … which marker matched (runs made before it was recorded have none)'],
  ['bytesSiteDown', '2a Bytes per cold open DELIVERED (written to the far side): site → phone'],
  ['bytesSiteUp', '2b … delivered: phone → site'],
  ['bytesDaemonDown', '2c … delivered: daemon → phone'],
  ['bytesDaemonUp', '2d … delivered: phone → daemon'],
  [
    'offeredSiteDown',
    '2e Bytes per cold open OFFERED to the link (some still queued when the run ended): site → phone',
  ],
  ['offeredSiteUp', '2f … offered: phone → site'],
  ['offeredDaemonDown', '2g … offered: daemon → phone'],
  ['offeredDaemonUp', '2h … offered: phone → daemon'],
  [
    'boardReads',
    '2i Daemon sessions that received 500 KB or more per cold open, counted a fixed time after the agenda showed (sessions, not routes: a read count is not inferred)',
  ],
  ['boardSessions', '2j … every daemon session that received 50 KB or more, in KB'],
  ['boardReadsLong', '2i′ Daemon sessions of 500 KB or more, counted 60 s after the agenda showed (A, re-run)'],
  ['boardSessionsLong', '2j′ … every daemon session that received 50 KB or more, in KB (A, re-run)'],
  ['answerBeforeApplied', '3a Blackout 30 s before the answer lands: times the daemon applied it'],
  ['answerBeforeSettle', '3b … restore → the daemon holds the answer, with nobody touching the phone'],
  ['answerBeforeUI', '3c … what the phone showed about it'],
  [
    'answerAfterApplied',
    '3d Blackout 30 s after it reached the daemon, before the reply: times applied (watched 30 s after restore)',
  ],
  ['answerAfterUI', '3e … what the phone showed about it'],
  [
    'reconnectSession',
    '4a Blackout 30 s: restore → the page has a session that is receiving (the first frame on a new one)',
  ],
  ['reconnectToLive', '4b … restore → live: that session AND an item raised then is shown'],
  ['falseDrops4408', '4c False 4408 drops in a quiet run (no blackout)'],
  ['quietDrops', '4d … every drop that run logged'],
  ['voicePath', '5 Voice mode pressed: what the phone did'],
];

/** One profile's table: BEFORE, and AFTER when a second results file is given. */
const renderProfile = (before: ProfileResults | undefined, after?: ProfileResults): string => {
  const rows = METRICS.filter(([key]) => before?.[key] !== undefined || after?.[key] !== undefined).map(
    ([key, label]) =>
      `| ${escapeCell(label)} | ${escapeCell(formatCell(before?.[key]))} | ${escapeCell(after === undefined ? 'PR 11' : formatCell(after[key]))} |`,
  );
  return ['| Measurement (M) | BEFORE (base) | AFTER |', '| --- | --- | --- |', ...rows].join('\n');
};

const PROFILE_TITLES: Readonly<Record<string, string>> = {
  clean: 'Clean control (0 ms RTT, unlimited, no loss)',
  A: 'Profile A (800 ms RTT, 256 kbps each way, 3% loss)',
  B: 'Profile B (2,000 ms RTT, 64 kbps each way, 10% loss)',
};

/** The per-profile tables of `RESULTS.md` for a whole run (`after` is a second run's results, from PR 11 on). */
export const renderTables = (
  before: Readonly<Record<string, ProfileResults>>,
  after?: Readonly<Record<string, ProfileResults>>,
): string =>
  Object.keys(before)
    .map(name => `### ${PROFILE_TITLES[name] ?? name}\n\n${renderProfile(before[name], after?.[name])}\n`)
    .join('\n');
