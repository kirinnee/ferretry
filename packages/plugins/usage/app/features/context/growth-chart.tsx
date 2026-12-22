import { useLayoutEffect, useRef, useState } from 'react';
import { useDataView, vizTone } from '@ferretry/app/ui';
import type { ContextAnalysis, ContextCompaction } from '../../../contract/index.ts';
import { axisTicks, clockText, tokensText } from './format.ts';
import { placeCompactionLabels } from './compaction-labels.ts';
import { GrowthData } from './growth-data.tsx';

/** The colour a ferret's curve is drawn in (the order of the drawn series), or a neutral one for a ferret with no curve. */
export const colourOfFerret = (analysis: ContextAnalysis, ferret: string): string => {
  const at = analysis.growth.series.findIndex(series => series.ferret === ferret);
  return at < 0 ? 'var(--border-strong)' : vizTone(at);
};

const HEIGHT = 190;
const PAD = { left: 38, right: 8, top: 14, bottom: 20 } as const;
/** The width a chart is drawn at before it has been measured (and where nothing can measure it). */
const DEFAULT_WIDTH = 560;

/** The width of an element, kept as it resizes. */
function useWidth(visible: boolean): readonly [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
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

/** A step path: the context holds its size between requests and changes at the next one. */
function stairs(
  points: readonly (readonly [number, number])[],
  x: (t: number) => number,
  y: (v: number) => number,
): string {
  return points
    .map(([t, value], index) => {
      const previous = points[index - 1];
      return index === 0 || previous === undefined
        ? `M${x(t).toFixed(1)},${y(value).toFixed(1)}`
        : `H${x(t).toFixed(1)}V${y(value).toFixed(1)}`;
    })
    .join('');
}

/** What the harness recorded of a compaction, in a sentence under the chart (the sizes are measured; none is made up). */
export function compactionSentence(compaction: ContextCompaction, name: string, number: number): string {
  const sizes =
    compaction.before !== null && compaction.after !== null
      ? ` ${tokensText(compaction.before)} → ${tokensText(compaction.after)}`
      : ' (the harness recorded no sizes)';
  return `C${String(number)} · ${name} turn ${String(compaction.turn)} ${compaction.trigger ?? 'compaction'}${sizes}`;
}

/**
 * THE CONTEXT GROWTH CHART: each ferret's context size after each request, against the window, with compactions and cache
 * misses marked. Drawn at the width it has, so its text keeps its size on a phone. The numbers are the harness's own
 * (measured); the same series is available as a table for a reader that cannot see the chart.
 */
export function GrowthChart({
  analysis,
  selected,
}: {
  readonly analysis: ContextAnalysis;
  /** The ferret drawn on top (the one chosen in the scope switch). */
  readonly selected: string | undefined;
}) {
  const [ref, width] = useWidth(analysis.growth.series.length > 0);
  const cool = useDataView() === 'cool';
  const { growth, compactions, members } = analysis;
  if (growth.series.length === 0)
    return (
      <p className="ctx-cap">No request in the transcripts read stated a context size, so there is no curve to draw.</p>
    );
  const all = growth.series.flatMap(series => series.points);
  const t0 = Math.min(...all.map(point => point[0]));
  const t1 = Math.max(...all.map(point => point[0]), t0 + 1);
  const peak = Math.max(...all.map(point => point[1]), growth.window ?? 0);
  const ticks = axisTicks(peak);
  const top = ticks.at(-1) ?? 1;
  const x = (t: number): number => PAD.left + ((t - t0) / (t1 - t0)) * (width - PAD.left - PAD.right);
  const y = (value: number): number => HEIGHT - PAD.bottom - (value / top) * (HEIGHT - PAD.top - PAD.bottom);
  const order = [...growth.series].sort((a, b) => Number(a.ferret === selected) - Number(b.ferret === selected));
  // Cool: the only line, or the chosen ferret's, gets a soft fill; with several lines and none chosen there is none.
  const filled = cool
    ? growth.series.length === 1
      ? growth.series[0]
      : growth.series.find(series => series.ferret === selected)
    : undefined;
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map(share => t0 + share * (t1 - t0));
  const nameOf = (id: string): string => members.find(member => member.id === id)?.name ?? id;
  const colourOf = (id: string): string => colourOfFerret(analysis, id);
  const labels = placeCompactionLabels(
    compactions.map(compaction => x(Date.parse(compaction.at))),
    width - PAD.right,
  );
  return (
    <div ref={ref} className="ctx-chart" data-context-chart="">
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${String(width)} ${String(HEIGHT)}`}
        role="img"
        aria-label={`Context size after each request, ${String(growth.series.length)} ferrets${growth.window === null ? '' : `, window ${tokensText(growth.window)}`}`}
      >
        {ticks.map(tick => (
          <g key={tick}>
            <line className="gl" x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text x={PAD.left - 5} y={y(tick) + 3} textAnchor="end">
              {tokensText(tick)}
            </text>
          </g>
        ))}
        {xTicks.map(t => (
          <text key={t} x={x(t)} y={HEIGHT - 5} textAnchor={t === t0 ? 'start' : t === t1 ? 'end' : 'middle'}>
            {clockText(t - t0)}
          </text>
        ))}
        {growth.window === null ? null : (
          <g>
            <line className="win" x1={PAD.left} x2={width - PAD.right} y1={y(growth.window)} y2={y(growth.window)} />
            <text x={width - PAD.right} y={y(growth.window) - 3} textAnchor="end" className="win-label">
              window {tokensText(growth.window)}
            </text>
          </g>
        )}
        {compactions.map((compaction, index) => (
          <g key={`${compaction.ferret}-${compaction.at}`}>
            <line
              className="cmp"
              x1={x(Date.parse(compaction.at))}
              x2={x(Date.parse(compaction.at))}
              y1={PAD.top}
              y2={HEIGHT - PAD.bottom}
            />
            {labels[index]?.row == null ? null : (
              <text
                x={x(Date.parse(compaction.at)) + (labels[index]?.anchor === 'end' ? -3 : 3)}
                y={PAD.top + 9 + labels[index].row * 13}
                textAnchor={labels[index]?.anchor}
                data-compaction-label=""
              >
                {labels[index]?.text}
              </text>
            )}
          </g>
        ))}
        {filled === undefined ? null : (
          <path
            d={`${stairs(filled.points, x, y)}V${String(y(0))}H${String(x(filled.points[0]?.[0] ?? t0))}Z`}
            fill={colourOf(filled.ferret)}
            fillOpacity={0.12}
            stroke="none"
          />
        )}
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
          {String(growth.series.length)} curves drawn: the ferrets with the largest context.{' '}
          {String(growth.omittedSeries)} more {growth.omittedSeries === 1 ? 'ferret has' : 'ferrets have'} a curve that
          is not drawn; choose one above to see it alone.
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
          The newest {String(compactions.length)} of {String(analysis.compactionsTotal)} compactions are marked; the
          older ones are left out.
        </p>
      ) : null}
      <GrowthData analysis={analysis} />
    </div>
  );
}
