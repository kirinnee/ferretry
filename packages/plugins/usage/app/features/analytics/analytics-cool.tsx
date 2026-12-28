/**
 * COOL MODE for the Insights splits: a donut drawn from the SAME rows (and the same words) the bar rows are drawn from.
 *
 * A donut is only honest for parts of one whole. These are: every session is in exactly one model, runtime, machine,
 * project or purpose, so the groups add up to the period. A group none of whose sessions has a figure is listed with its
 * word ("unpriced") and left out of the ring; when any session is unknown the middle says "≥" and the note says how many.
 */

import { DonutChart, type DonutSlice } from '@ferretry/app/ui';
import {
  CostSplit,
  foldRows,
  MetricSplit,
  type MetricSplitProps,
  signOfRows,
  splitReading,
} from './analytics-cost-rows.tsx';
import { formatUsd, type AnalyticsModelShare } from './analytics-overview.ts';

/** The colour of "other N" and of a part with no figure: neutral, so no chart colour stands for them. */
export const NEUTRAL_TONE = 'var(--fg-soft)';

/** The most parts a ring colours: the rest fold into "other N" (the theme has six chart colours, and they would repeat). */
const MAX_PARTS = 6;

export interface SplitDonutProps extends MetricSplitProps {
  /** What the ring's middle names, e.g. "Equivalent API cost". */
  readonly total: string;
}

export function SplitDonut({ label, rows, format, unknownWord, limit, total }: SplitDonutProps) {
  const shown = foldRows(rows, limit);
  const known = shown.filter(row => row.unknown < row.sessions);
  // Nothing to draw (no group, or no figure at all): the bar rows already say it in words.
  if (known.length === 0)
    return <MetricSplit {...{ label, rows, format, unknownWord }} {...(limit === undefined ? {} : { limit })} />;
  const left = shown.reduce((sum, row) => sum + row.unknown, 0);
  const sessions = shown.reduce((sum, row) => sum + row.sessions, 0);
  const foldedAt = limit !== undefined && rows.length > limit ? shown.length - 1 : -1;
  const slices: DonutSlice[] = shown.map((row, index) => {
    const { none, amount } = splitReading(row, format, unknownWord);
    return {
      ...(index === foldedAt ? { tone: NEUTRAL_TONE } : {}),
      ...(none ? { unknown: true } : {}),
      key: `${String(index)}:${row.key}`,
      label: row.key,
      value: none ? 0 : row.value,
      text: amount,
      ...(none ? { share: '—' } : {}),
    };
  });
  return (
    <DonutChart
      centre={{ value: known.reduce((sum, row) => sum + row.value, 0), label: total }}
      format={value => `${signOfRows(shown)}${format(value)}`}
      hideTitle
      note={
        left === 0
          ? undefined
          : `${String(left)} of ${String(sessions)} session${sessions === 1 ? '' : 's'} ${unknownWord}, left out of the ring, so the total is at least this much. Shares are of the known part.`
      }
      slices={slices}
      title={label}
    />
  );
}

/** The session pane's cost by model, as a ring: the rows `CostSplit` lists, and its "unpriced" row in the same words. */
export function CostDonut({
  shares,
  unpriced = 0,
  childrenPartial = false,
  label,
}: {
  readonly shares: readonly AnalyticsModelShare[];
  readonly unpriced?: number;
  /** The daemon listed only some of the children, so the total is a lower bound even when all of those are priced. */
  readonly childrenPartial?: boolean;
  readonly label: string;
}) {
  // Nothing priced: the rows already say how many sessions are unpriced.
  if (shares.length === 0) return <CostSplit label={label} shares={shares} unpriced={unpriced} />;
  const folded = shares.length > MAX_PARTS ? shares.slice(MAX_PARTS - 1) : [];
  const parts = [
    ...shares.slice(0, folded.length > 0 ? MAX_PARTS - 1 : shares.length).map(share => ({ ...share, other: false })),
    ...(folded.length > 0
      ? [
          {
            model: `other ${String(folded.length)}`,
            costMicros: folded.reduce((sum, share) => sum + share.costMicros, 0),
            sessions: folded.reduce((sum, share) => sum + share.sessions, 0),
            other: true,
          },
        ]
      : []),
  ];
  const slices: DonutSlice[] = [
    ...parts.map(part => ({
      key: part.model,
      label: part.model,
      value: part.costMicros,
      text: formatUsd(part.costMicros),
      ...(part.other ? { tone: NEUTRAL_TONE } : {}),
    })),
    ...(unpriced > 0
      ? [
          {
            key: 'unpriced',
            label: 'no list price',
            value: 0,
            text: `${String(unpriced)} ${unpriced === 1 ? 'session' : 'sess.'}`,
            share: '—',
            unknown: true,
          },
        ]
      : []),
  ];
  return (
    <DonutChart
      centre={{ value: shares.reduce((sum, share) => sum + share.costMicros, 0), label: 'Equivalent cost' }}
      format={micros => `${unpriced > 0 || childrenPartial ? '≥ ' : ''}${formatUsd(micros)}`}
      note={
        unpriced > 0
          ? 'Sessions with no list price are left out of the ring, so the total is at least this much.'
          : childrenPartial
            ? 'Not every child was listed, so the total is at least this much.'
            : undefined
      }
      slices={slices}
      title={label}
    />
  );
}

/** One kind of token, or `null` when the session did not record it. */
export interface TokenPart {
  readonly key: string;
  readonly label: string;
  readonly value: number | null;
}

/** A session's tokens by kind, as a ring; a kind it did not record is named, never drawn as 0. */
export function TokensDonut({ parts }: { readonly parts: readonly TokenPart[] }) {
  const recorded = parts.filter(part => part.value !== null);
  if (recorded.length === 0) return null;
  const missing = parts.length - recorded.length;
  const count = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  return (
    <DonutChart
      centre={{ value: recorded.reduce((sum, part) => sum + (part.value ?? 0), 0), label: 'Tokens' }}
      format={value => `${missing > 0 ? '≥ ' : ''}${count.format(value)}`}
      note={missing > 0 ? 'A kind this session did not record is left out of the ring.' : undefined}
      slices={parts.map(part => ({
        key: part.key,
        label: part.label,
        value: part.value ?? 0,
        text: part.value === null ? 'not recorded' : count.format(part.value),
        ...(part.value === null ? { share: '—', unknown: true } : {}),
      }))}
      title="Tokens by kind, this session only"
    />
  );
}
