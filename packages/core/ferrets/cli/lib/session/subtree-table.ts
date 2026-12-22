import type { SubtreeRow, SubtreeView } from '../../../contract/index.ts';
import { type SpendRead, subtreeSpendCell, subtreeSpendNote } from './spend.ts';

const HEADER: readonly string[] = ['FERRET', 'MODEL', 'STATE', 'TASK', 'PR', 'LAST'];

/** `3m`, `2h`, `5d`: the coarsest whole unit, `now` under a minute. */
function sinceLabel(nowMs: number, instant: string): string {
  const ms = nowMs - Date.parse(instant);
  if (Number.isNaN(ms) || ms < 60_000) return 'now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

const stateCell = (row: SubtreeRow, nowMs: number | undefined): string =>
  row.state === 'ended' && row.endedAt !== undefined
    ? nowMs === undefined
      ? `ended ${row.endedAt}`
      : `ended ${sinceLabel(nowMs, row.endedAt)}`
    : row.state;

/** `#42 CI passing` for an open PR, `#42 merged` once CI no longer matters, `-` without one. */
export function prCell(pr: SubtreeRow['pr']): string {
  if (pr === undefined) return '-';
  const live = pr.state === 'open' || pr.state === 'unknown';
  return [`#${pr.number}`, pr.draft && live ? 'draft' : undefined, live ? `CI ${pr.checks}` : pr.state]
    .filter(part => part !== undefined)
    .join(' ');
}

const taskCell = (row: SubtreeRow): string => {
  const task = row.task ?? row.card; // `task` is the former key
  return task === undefined ? '-' : [task.ref, task.lane].filter(part => part !== undefined).join(' ');
};

/** The table a lead reads: one line per descendant, a helper's own helpers indented beneath it. */
export function renderSubtreeTable(view: SubtreeView, nowMs: number | undefined, spend?: SpendRead): string[] {
  const count = view.rows.length;
  const title = `${view.root.name} (${view.root.id}): ${count} ${count === 1 ? 'descendant' : 'descendants'}`;
  if (count === 0) return [`${title}; ended ones show for ${Math.round(view.endedWindowMs / 60_000)}m`];
  const rows = view.rows.map(row => [
    `${'  '.repeat(row.depth - 1)}${row.name}`,
    row.model ?? '-',
    stateCell(row, nowMs),
    taskCell(row),
    prCell(row.pr),
    // The spend sits before LAST (free text, never padded): only when Usage answered.
    ...(spend === undefined ? [] : [subtreeSpendCell(spend, row.id)]),
    row.last === undefined ? '-' : `[${sinceLabel(nowMs ?? Date.parse(view.at), row.last.at)}] ${row.last.text}`,
  ]);
  const header = spend === undefined ? HEADER : [...HEADER.slice(0, -1), 'SPEND 1H / 24H', 'LAST'];
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map(cells => (cells[column] ?? '').length)),
  );
  const render = (cells: readonly string[]): string =>
    cells.map((cell, column) => (column === cells.length - 1 ? cell : cell.padEnd(widths[column] ?? 0))).join('  ');
  return [title, render(header), ...rows.map(render), ...(spend === undefined ? [] : [subtreeSpendNote(spend)])];
}
