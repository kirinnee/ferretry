/**
 * THE CHART OF A DATA VIEW (topic pages, plan 2): bars or a line, drawn by us in SVG with the app's own series colours (`--viz-1…`).
 * WorkProse keeps every chart a fence asks for as CODE on purpose (work-prose.tsx: no door is lent); this is a different thing, drawn
 * from rows the page parsed itself, never from a payload that carries markup or code.
 *
 * Readable without colour: every mark carries its value as text, from two series on each value also says which series it is, and the
 * lines differ in their dashes as well as their colour. A table of the same rows is one tap away (the view's own switch).
 */

import type { DataTable, ViewSpec } from '../../lib/topic-data.ts';
import { type ChartModel, chartOf, withUnit } from '../../lib/topic-data-models.ts';

type ChartView = Extract<ViewSpec, { as: 'chart' }>;

/** More marks than this and the picture is cut, the table has every row. */
const MAX_MARKS = 60;
const DASHES = ['', '6 3', '2 3', '8 3 2 3'] as const;
const slot = (index: number): string => `var(--viz-${String(index + 1)})`;

const W = 340;
const LEFT = 36;
const RIGHT = 52;

function Legend({ names }: { readonly names: readonly string[] }) {
  if (names.length < 2) return null;
  return (
    <ul className="fy-data__legend">
      {names.map((name, index) => (
        <li key={name}>
          <svg aria-hidden="true" height="10" width="22">
            <line stroke={slot(index)} strokeDasharray={DASHES[index]} strokeWidth="3" x1="0" x2="22" y1="5" y2="5" />
          </svg>
          {name}
        </li>
      ))}
    </ul>
  );
}

function Bars({ model }: { readonly model: ChartModel }) {
  const first = model.series[0];
  const rows = (first?.points ?? []).slice(0, MAX_MARKS);
  const many = model.series.length > 1;
  const inner = W - LEFT - RIGHT * 1.4;
  const span = model.max - model.min || 1;
  const x = (value: number): number => LEFT + ((value - model.min) / span) * inner;
  const zero = x(0);
  const BAR = 14;
  const GAP = 3;
  const group = model.series.length * (BAR + GAP) + 18;
  const height = rows.length * group + 8;
  return (
    <svg
      aria-label={`Bars: ${model.series.map(each => each.name).join(', ')}`}
      className="fy-data__svg"
      role="img"
      viewBox={`0 0 ${String(W)} ${String(height)}`}
    >
      <line className="fy-data__axis" x1={zero} x2={zero} y1="0" y2={height} />
      {rows.map((row, at) => {
        const top = at * group + 4;
        return (
          <g key={row.row}>
            <text className="fy-data__label" x={LEFT} y={top + 11}>
              {row.label}
            </text>
            {model.series.map((series, index) => {
              const value = series.points[at]?.value;
              const y = top + 16 + index * (BAR + GAP);
              if (value === undefined)
                return (
                  <text className="fy-data__value" key={series.name} x={zero + 4} y={y + 11}>
                    {many ? `${series.name} ` : ''}no value
                  </text>
                );
              const end = x(value);
              return (
                <g key={series.name}>
                  <rect
                    fill={slot(index)}
                    height={BAR}
                    rx="3"
                    width={Math.max(2, Math.abs(end - zero))}
                    x={Math.min(zero, end)}
                    y={y}
                  />
                  <text className="fy-data__value" x={Math.max(end, zero) + 5} y={y + 11}>
                    {many ? `${series.name} ` : ''}
                    {withUnit(value, model.unit)}
                  </text>
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

function Line({ model }: { readonly model: ChartModel }) {
  const H = 190;
  const TOP = 14;
  const BOTTOM = 28;
  const first = model.series[0];
  const points = first?.points ?? [];
  const count = points.length;
  const span = model.max - model.min || 1;
  const x = (at: number): number => LEFT + (count < 2 ? 0.5 : at / (count - 1)) * (W - LEFT - RIGHT);
  const y = (value: number): number => TOP + (1 - (value - model.min) / span) * (H - TOP - BOTTOM);
  const dots = count <= MAX_MARKS;
  const last = (series: (typeof model.series)[number]): { at: number; value: number } | undefined => {
    for (let at = series.points.length - 1; at >= 0; at -= 1) {
      const value = series.points[at]?.value;
      if (value !== undefined) return { at, value };
    }
    return undefined;
  };
  return (
    <svg
      aria-label={`Line: ${model.series.map(each => each.name).join(', ')}, ${String(count)} points`}
      className="fy-data__svg"
      role="img"
      viewBox={`0 0 ${String(W)} ${String(H)}`}
    >
      {model.ticks.map(tick => (
        <g key={tick}>
          <line className="fy-data__grid" x1={LEFT} x2={W - RIGHT} y1={y(tick)} y2={y(tick)} />
          <text className="fy-data__tick" textAnchor="end" x={LEFT - 6} y={y(tick) + 4}>
            {tick}
          </text>
        </g>
      ))}
      {model.series.map((series, index) => {
        // A gap (an empty cell) breaks the line; a value never becomes a zero.
        const runs: string[][] = [[]];
        series.points.forEach((point, at) => {
          if (point.value === undefined) runs.push([]);
          else (runs.at(-1) as string[]).push(`${String(x(at))},${String(y(point.value))}`);
        });
        const end = last(series);
        return (
          <g key={series.name}>
            {runs
              .filter(run => run.length > 1)
              .map(run => (
                <polyline
                  fill="none"
                  key={run[0]}
                  points={run.join(' ')}
                  stroke={slot(index)}
                  strokeDasharray={DASHES[index]}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              ))}
            {dots
              ? series.points.map((point, at) =>
                  point.value === undefined ? null : (
                    <circle cx={x(at)} cy={y(point.value)} fill={slot(index)} key={point.row} r="3.5">
                      <title>{`${point.label}: ${series.name} ${withUnit(point.value, model.unit)}`}</title>
                    </circle>
                  ),
                )
              : null}
            {end === undefined ? null : (
              <text className="fy-data__value" x={x(end.at) + 7} y={y(end.value) + 4}>
                {model.series.length > 1 ? `${series.name} ` : ''}
                {withUnit(end.value, model.unit)}
              </text>
            )}
          </g>
        );
      })}
      <text className="fy-data__tick" x={LEFT} y={H - 8}>
        {points[0]?.label ?? ''}
      </text>
      {count > 1 ? (
        <text className="fy-data__tick" textAnchor="end" x={W - RIGHT} y={H - 8}>
          {points[count - 1]?.label ?? ''}
        </text>
      ) : null}
    </svg>
  );
}

export function TopicChart({ table, view }: { readonly table: DataTable; readonly view: ChartView }) {
  const model = chartOf(table, view);
  const total = model.series[0]?.points.length ?? 0;
  if (total === 0) return <p className="fy-topic__muted">There are no rows to draw yet.</p>;
  return (
    <div className="fy-data__chart" data-chart={model.shape}>
      <Legend names={model.series.map(each => each.name)} />
      {model.shape === 'bars' ? <Bars model={model} /> : <Line model={model} />}
      {model.shape === 'bars' && total > MAX_MARKS ? (
        <p className="fy-topic__muted">{`The picture shows the first ${String(MAX_MARKS)} of ${String(total)} rows; the table has them all.`}</p>
      ) : null}
    </div>
  );
}
