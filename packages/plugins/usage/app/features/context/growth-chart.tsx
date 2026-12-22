/** The context-growth chart, its compaction labels and the table of the same data. */
import { useLayoutEffect, useRef, useState } from 'react';
import type { ContextAnalysis, ContextCompaction } from '../../../contract/index.ts';
import { axisTicks, clockText, tokensText } from './format.ts';

const SERIES = [
  'var(--viz-1)',
  'var(--viz-2)',
  'var(--viz-3)',
  'var(--viz-4)',
  'var(--viz-5)',
  'var(--viz-6)',
] as const;

export const colourOfFerret = (analysis: ContextAnalysis, ferret: string): string => {
  const at = analysis.growth.series.findIndex(series => series.ferret === ferret);
  return at < 0 ? 'var(--border-strong)' : (SERIES[at % SERIES.length] as string);
};

const HEIGHT = 190;
const PAD = { left: 38, right: 8, top: 14, bottom: 20 } as const;

/** The width of the element while it is on screen. */
function useWidth(visible: boolean): readonly [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(560);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!visible || element === null) return;
    const initial = Math.floor(element.getBoundingClientRect().width);
    if (initial > 0) setWidth(initial);
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(entries => {
      const next = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, [visible]);
  return [ref, width];
}

const stairs = (points: readonly (readonly [number, number])[], x: (t: number) => number, y: (v: number) => number) =>
  points
    .map(
      ([t, value], index) =>
        `${index === 0 ? 'M' : `H${x(t).toFixed(1)}V`}${index === 0 ? `${x(t).toFixed(1)},` : ''}${y(value).toFixed(1)}`,
    )
    .join('');

export function compactionSentence(compaction: ContextCompaction, name: string, number: number): string {
  const sizes =
    compaction.before !== null && compaction.after !== null
      ? ` ${tokensText(compaction.before)} → ${tokensText(compaction.after)}`
      : ' (the harness recorded no sizes)';
  return `C${number} · ${name} turn ${compaction.turn} ${compaction.trigger ?? 'compaction'}${sizes}`;
}

// ── Compaction labels: each takes the first of three rows it does not touch, or none when all are taken.
const GAP = 3;
const LABEL_ROWS = 3;
const labelWidth = (number: number, prefix: boolean): number => 6 * (String(number).length + (prefix ? 1 : 0)) + 4;

/** `C1` while the lines are far enough apart, the bare number when they are not; flipped left at the right edge. */
function placeLabels(xs: readonly number[], right: number) {
  const taken: number[] = Array.from({ length: LABEL_ROWS }, () => Number.NEGATIVE_INFINITY);
  const prefix = xs.every((x, index) => {
    const next = xs[index + 1];
    return next === undefined || x + GAP + labelWidth(index + 1, true) <= next;
  });
  return xs.map((x, index) => {
    const width = labelWidth(index + 1, prefix);
    const anchor = x + GAP + width > right ? ('end' as const) : ('start' as const);
    const from = anchor === 'start' ? x + GAP : x - GAP - width;
    const row = taken.findIndex(edge => from >= edge);
    if (row >= 0) taken[row] = from + width;
    return { row: row < 0 ? null : row, anchor, text: `${prefix ? 'C' : ''}${index + 1}` };
  });
}

export function GrowthChart({
  analysis,
  selected,
}: {
  readonly analysis: ContextAnalysis;
  readonly selected: string | undefined;
}) {
  const [ref, width] = useWidth(analysis.growth.series.length > 0);
  const { growth, compactions } = analysis;
  if (growth.series.length === 0)
    return (
      <p className="ctx-cap">No request in the transcripts read stated a context size, so there is no curve to draw.</p>
    );
  const all = growth.series.flatMap(series => series.points);
  const t0 = Math.min(...all.map(point => point[0]));
  const t1 = Math.max(...all.map(point => point[0]), t0 + 1);
  const ticks = axisTicks(Math.max(...all.map(point => point[1]), growth.window ?? 0));
  const top = ticks.at(-1) ?? 1;
  const x = (t: number): number => PAD.left + ((t - t0) / (t1 - t0)) * (width - PAD.left - PAD.right);
  const y = (value: number): number => HEIGHT - PAD.bottom - (value / top) * (HEIGHT - PAD.top - PAD.bottom);
  const nameOf = (id: string): string => analysis.members.find(member => member.id === id)?.name ?? id;
  const colourOf = (id: string): string => colourOfFerret(analysis, id);
  const order = [...growth.series].sort((a, b) => Number(a.ferret === selected) - Number(b.ferret === selected));
  const labels = placeLabels(
    compactions.map(compaction => x(Date.parse(compaction.at))),
    width - PAD.right,
  );
  const edge = { x1: PAD.left, x2: width - PAD.right };
  return (
    <div ref={ref} className="ctx-chart" data-context-chart="">
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={`Context size after each request, ${growth.series.length} ferrets${growth.window === null ? '' : `, window ${tokensText(growth.window)}`}`}
      >
        {ticks.map(tick => (
          <g key={tick}>
            <line className="gl" {...edge} y1={y(tick)} y2={y(tick)} />
            <text x={PAD.left - 5} y={y(tick) + 3} textAnchor="end">
              {tokensText(tick)}
            </text>
          </g>
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map(share => {
          const t = t0 + share * (t1 - t0);
          return (
            <text
              key={share}
              x={x(t)}
              y={HEIGHT - 5}
              textAnchor={share === 0 ? 'start' : share === 1 ? 'end' : 'middle'}
            >
              {clockText(t - t0)}
            </text>
          );
        })}
        {growth.window === null ? null : (
          <g>
            <line className="win" {...edge} y1={y(growth.window)} y2={y(growth.window)} />
            <text x={width - PAD.right} y={y(growth.window) - 3} textAnchor="end" className="win-label">
              window {tokensText(growth.window)}
            </text>
          </g>
        )}
        {compactions.map((compaction, index) => {
          const at = x(Date.parse(compaction.at));
          const label = labels[index];
          return (
            <g key={`${compaction.ferret}-${compaction.at}`}>
              <line className="cmp" x1={at} x2={at} y1={PAD.top} y2={HEIGHT - PAD.bottom} />
              {label?.row == null ? null : (
                <text
                  x={at + (label.anchor === 'end' ? -3 : 3)}
                  y={PAD.top + 9 + label.row * 13}
                  textAnchor={label.anchor}
                  data-compaction-label=""
                >
                  {label.text}
                </text>
              )}
            </g>
          );
        })}
        {order.map(series => (
          <path
            key={series.ferret}
            d={stairs(series.points, x, y)}
            fill="none"
            stroke={colourOf(series.ferret)}
            strokeWidth={series.ferret === selected ? 2 : 1.4}
            strokeLinejoin="round"
          >
            <title>{nameOf(series.ferret)}</title>
          </path>
        ))}
        {growth.misses.map(miss => (
          <circle
            key={`${miss.ferret}-${miss.t}`}
            cx={x(miss.t)}
            cy={y(miss.tokens)}
            r={3.2}
            className="miss"
            stroke={colourOf(miss.ferret)}
          />
        ))}
      </svg>
      <ul className="ctx-legend">
        {growth.series.map(series => (
          <li key={series.ferret}>
            <i className="ln" style={{ background: colourOf(series.ferret) }} />
            {nameOf(series.ferret)}
          </li>
        ))}
        <li>
          <i className="dotmark" />
          cache miss
        </li>
      </ul>
      {growth.omittedSeries === 0 ? null : (
        <p className="ctx-cap" data-context-omitted="">
          {growth.series.length} curves drawn: the ferrets with the largest context. {growth.omittedSeries} more{' '}
          {growth.omittedSeries === 1 ? 'ferret has' : 'ferrets have'} a curve that is not drawn; choose one above to
          see it alone.
        </p>
      )}
      {compactions.length === 0 ? null : (
        <p className="ctx-cap">
          {compactions.map((compaction, index) => (
            <span key={`${compaction.ferret}-${compaction.at}`}>
              {index > 0 ? ' · ' : ''}
              {compactionSentence(compaction, nameOf(compaction.ferret), index + 1)}
            </span>
          ))}
        </p>
      )}
      {analysis.compactionsTotal > compactions.length ? (
        <p className="ctx-cap">
          The newest {compactions.length} of {analysis.compactionsTotal} compactions are marked; the older ones are left
          out.
        </p>
      ) : null}
      <GrowthData analysis={analysis} />
    </div>
  );
}

// ── The same numbers as a table, for a reader who cannot see the chart.
const PAGE_ROWS = 50;

function GrowthData({ analysis }: { readonly analysis: ContextAnalysis }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const { growth, compactions, members } = analysis;
  const points = growth.series.flatMap(series =>
    series.points.map(([at, tokens]) => ({
      at,
      tokens: tokens as number | null,
      ferret: series.ferret,
      marker: 'Request',
    })),
  );
  const rows = [
    ...points,
    ...growth.misses.map(miss => ({ at: miss.t, tokens: miss.tokens, ferret: miss.ferret, marker: 'Cache miss' })),
    ...compactions.map((item, index) => ({
      at: Date.parse(item.at),
      tokens: item.after,
      ferret: item.ferret,
      marker: `C${index + 1} · ${item.trigger ?? 'compaction'} · ${item.before === null ? 'before not stated' : `${item.before.toLocaleString('en-US')} before`}`,
    })),
  ].sort((a, b) => a.at - b.at);
  const seen = new Map<string, number>();
  const keyed = rows.map(row => {
    const identity = JSON.stringify([row.ferret, row.at, row.tokens, row.marker]);
    const occurrence = seen.get(identity) ?? 0;
    seen.set(identity, occurrence + 1);
    return { ...row, key: `${identity}:${occurrence}` };
  });
  const start = Math.min(page * PAGE_ROWS, Math.max(0, Math.ceil(rows.length / PAGE_ROWS) - 1) * PAGE_ROWS);
  const firstAt = Math.min(...points.map(point => point.at));
  return (
    <details className="ctx-chart-data" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        Chart data · {points.length} points, {growth.misses.length + compactions.length} markers
      </summary>
      {open ? (
        <>
          <p className="ctx-cap">
            Elapsed time starts at the first plotted request. Window:{' '}
            {growth.window === null ? 'not stated' : `${growth.window.toLocaleString('en-US')} tokens`}. Values are
            exact; the same thinning and omissions as the chart apply.
          </p>
          <div>
            <table className="ctx-t">
              <caption className="ctx-cap">Plotted context values and markers</caption>
              <thead>
                <tr>
                  <th>Ferret</th>
                  <th className="r">Elapsed (s)</th>
                  <th className="r">Tokens</th>
                  <th>Point / marker</th>
                </tr>
              </thead>
              <tbody>
                {keyed.slice(start, start + PAGE_ROWS).map(row => (
                  <tr key={row.key}>
                    <th scope="row">{members.find(member => member.id === row.ferret)?.name ?? row.ferret}</th>
                    <td className="r">{((row.at - firstAt) / 1_000).toFixed(3)}</td>
                    <td className="r">{row.tokens === null ? 'not stated' : row.tokens.toLocaleString('en-US')}</td>
                    <td>{row.marker}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ctx-chart-data-pages">
            <span className="ctx-cap">
              {start + 1}–{Math.min(start + PAGE_ROWS, rows.length)} of {rows.length} rows
            </span>
            <button
              className="ctx-btn"
              type="button"
              aria-label="Previous chart data page"
              disabled={start === 0}
              onClick={() => setPage(Math.max(0, start / PAGE_ROWS - 1))}
            >
              Previous
            </button>
            <button
              className="ctx-btn"
              type="button"
              aria-label="Next chart data page"
              disabled={start + PAGE_ROWS >= rows.length}
              onClick={() => setPage(start / PAGE_ROWS + 1)}
            >
              Next
            </button>
          </div>
        </>
      ) : null}
    </details>
  );
}
