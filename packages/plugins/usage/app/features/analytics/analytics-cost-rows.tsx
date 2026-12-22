/** What every cost surface shares: a split drawn as label, bar and amount (never a table, so the amount stays on screen at 320px), and the chip naming what a dollar figure leaves out. */
import { Badge } from '@ferretry/app/ui';
import { type AnalyticsModelShare, formatUsd } from './analytics-overview.ts';

/** "14 unpriced": the part of a period a dollar figure does not include. Nothing when there is none. */
export function UnpricedChip({ count, className }: { readonly count: number; readonly className?: string }) {
  if (count === 0) return null;
  return (
    <Badge
      tone="warn"
      className={className}
      title={`${count} session${count === 1 ? '' : 's'} could not be priced, so the amount leaves ${count === 1 ? 'it' : 'them'} out`}
      data-unpriced={count}
    >
      {count} unpriced
    </Badge>
  );
}

const DASHED = 'h-2 rounded-full border border-dashed border-warn-border';

function Bar({ percent }: { readonly percent: number }) {
  return (
    <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-surface-2">
      <span className="block h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
    </span>
  );
}

/** Rows past `limit` fold into one "other N" row, whose figures are `sum` of the tail's. */
const fold = <Row extends object>(
  rows: readonly Row[],
  limit: number | undefined,
  name: keyof Row,
  sum: readonly (keyof Row)[],
): readonly Row[] => {
  if (limit === undefined || rows.length <= limit) return rows;
  const tail = rows.slice(limit - 1);
  const other = Object.fromEntries(sum.map(key => [key, tail.reduce((total, row) => total + Number(row[key]), 0)]));
  return [...rows.slice(0, limit - 1), { ...other, [name]: `other ${tail.length}` } as Row];
};

export interface CostSplitProps {
  readonly shares: readonly AnalyticsModelShare[];
  /** Sessions the amounts leave out; drawn as a last row with a count instead of a bar. */
  readonly unpriced?: number;
  /** Fold rows past this many into "other N". */
  readonly limit?: number;
  readonly label: string;
}

/** Cost per model, most expensive first, each bar scaled to the largest. */
export function CostSplit({ shares, unpriced = 0, limit, label }: CostSplitProps) {
  const rows = fold(shares, limit, 'model', ['costMicros', 'sessions']);
  if (rows.length === 0 && unpriced === 0)
    return <p className="m-0 text-cell text-muted">Nothing was priced in this period.</p>;
  const largest = Math.max(1, ...rows.map(row => row.costMicros));
  const track = 'grid grid-cols-[minmax(0,9rem)_minmax(2rem,1fr)_auto] items-center gap-sm text-cell';
  return (
    <ul aria-label={label} className="m-0 grid list-none gap-sm p-0">
      {rows.map(row => (
        <li key={row.model} className={track} data-cost-row={row.model}>
          <span className="mono truncate text-fg-soft" title={row.model}>
            {row.model}
          </span>
          <Bar percent={Math.max(2, (100 * row.costMicros) / largest)} />
          <span className="mono text-right tabular-nums text-fg">{formatUsd(row.costMicros)}</span>
        </li>
      ))}
      {unpriced > 0 && (
        <li className={track} data-cost-row="unpriced">
          <span className="truncate text-warn">unpriced</span>
          <span aria-hidden="true" className={DASHED} />
          <span className="mono text-right tabular-nums text-muted">
            {`${unpriced} ${unpriced === 1 ? 'session' : 'sess.'}`}
          </span>
        </li>
      )}
    </ul>
  );
}

/** One row of a split: a group's value in display units, and how many of its sessions it leaves out. */
export interface MetricSplitRow {
  readonly key: string;
  readonly value: number;
  /** Sessions whose figure is unknown. When it is every session, the row has no value at all. */
  readonly unknown: number;
  readonly sessions: number;
}

export interface MetricSplitProps {
  readonly label: string;
  readonly rows: readonly MetricSplitRow[];
  readonly format: (value: number) => string;
  /** What a session with no figure is called: "unpriced", "not counted". */
  readonly unknownWord: string;
  /** Fold rows past this many into "other N". */
  readonly limit?: number;
}

/**
 * Any metric split by a label, largest first. A gap is said once, where it is: a group none of whose sessions has a
 * figure shows the word and a dashed bar instead of $0.00; a group only some of whose sessions have one shows its known
 * amount as a lower bound ("≥ $12.40"), the count in the hover; a fully known row says nothing extra.
 */
export function MetricSplit({ label, rows, format, unknownWord, limit }: MetricSplitProps) {
  const shown = fold(rows, limit, 'key', ['value', 'unknown', 'sessions']);
  if (shown.length === 0) return <p className="m-0 text-cell text-muted">No sessions in this period.</p>;
  const largest = Math.max(0, ...shown.map(row => row.value));
  return (
    <ul aria-label={label} className="m-0 grid list-none gap-sm p-0">
      {shown.map(row => {
        const none = row.unknown === row.sessions;
        const note =
          row.unknown === 0
            ? undefined
            : `${row.unknown} of ${row.sessions} session${row.sessions === 1 ? '' : 's'} ${unknownWord}${none ? '' : ', so this is a lower bound'}`;
        return (
          <li
            key={row.key}
            className="grid grid-cols-[minmax(0,10rem)_minmax(2rem,1fr)_auto] items-center gap-sm text-cell"
            data-split-row={row.key}
            title={note}
          >
            <span className="mono truncate text-fg-soft" title={row.key}>
              {row.key}
            </span>
            {none ? (
              <span aria-hidden="true" className={DASHED} />
            ) : (
              <Bar percent={largest > 0 ? Math.max(2, (100 * row.value) / largest) : 2} />
            )}
            <span
              className={`mono whitespace-nowrap text-right tabular-nums ${none ? 'text-warn' : 'text-fg'}`}
              data-split-amount=""
            >
              {none ? unknownWord : `${row.unknown > 0 ? '≥ ' : ''}${format(row.value)}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
