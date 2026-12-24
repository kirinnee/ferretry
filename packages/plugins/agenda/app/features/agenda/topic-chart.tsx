/**
 * THE CHART OF A DATA VIEW (topic pages, plan 2): bars or a line, drawn by us in SVG with the app's own series colours (`--viz-1…`).
 * WorkProse keeps every chart a fence asks for as CODE on purpose (work-prose.tsx: no door is lent); this is a different thing, drawn
 * from rows the page parsed itself, never from a payload that carries markup or code.
 *
 * NO LABEL IS EVER CUT. An SVG clips what leaves its box, so no text is given a room picked by hand: the room is worked out from the
 * text that has to go in it (`room`, a generous width per character at the drawing's own font size, which scales with the drawing),
 * the axis numbers get the width of the longest number, the end of a line gets the width of its label, a bar is as long as what is
 * left once its value has its room, a category name wraps onto more lines. If a label cannot hold even then (a series name longer
 * than the drawing), the series name is left out of it and the legend names the series. A label's room comes from its own text (a generous
 * width per character) and a test holds every label inside the drawing; a number too long for any label is not drawn: the table shows it.
 *
 * Readable without colour: every mark carries its value as text, from two series on each value also says which series it is, and
 * the lines differ in their dashes as well as their colour. A table of the same rows is one tap away (the view's own switch).
 */

import {
  type BarsLayout,
  barsLayout,
  FONT,
  type LineLayout,
  lineLayout,
  MAX_MARKS,
  W,
} from '../../lib/topic-chart-layout.ts';
import type { DataTable, ViewSpec } from '../../lib/topic-data.ts';
import { type ChartModel, chartOf, withUnit } from '../../lib/topic-data-models.ts';

type ChartView = Extract<ViewSpec, { as: 'chart' }>;

const DASHES = ['', '6 3', '2 3', '8 3 2 3'] as const;
const slot = (index: number): string => `var(--viz-${String(index + 1)})`;

function Legend({ names, numbered }: { readonly names: readonly string[]; readonly numbered: boolean }) {
  if (names.length < 2) return null;
  return (
    <ul className="fy-data__legend">
      {names.map((name, index) => (
        <li key={name}>
          <svg aria-hidden="true" height="10" width="22">
            <line stroke={slot(index)} strokeDasharray={DASHES[index]} strokeWidth="3" x1="0" x2="22" y1="5" y2="5" />
          </svg>
          {numbered ? `${String(index + 1)}: ${name}` : name}
        </li>
      ))}
    </ul>
  );
}

function Bars({ model, layout }: { readonly model: ChartModel; readonly layout: BarsLayout }) {
  return (
    <svg
      aria-label={`Bars: ${model.series.map(each => each.name).join(', ')}`}
      className="fy-data__svg"
      fontSize={FONT}
      role="img"
      viewBox={`0 0 ${String(W)} ${String(layout.height)}`}
    >
      <line className="fy-data__axis" x1={layout.zero} x2={layout.zero} y1="0" y2={layout.height} />
      {layout.rows.map((row, at) => (
        <g key={model.series[0]?.points[at]?.row ?? at}>
          {row.lines.map((line, place) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one label are cut from it in order and never reordered
            <text className="fy-data__label" key={place} x={layout.pad} y={row.start + FONT + place * (FONT + 3)}>
              {line}
            </text>
          ))}
          {row.marks.map((mark, index) => {
            const series = model.series[index];
            const y = row.barsFrom + index * layout.step;
            return (
              <g key={series?.name ?? index}>
                {mark.bar === undefined ? null : (
                  <rect
                    fill={slot(index)}
                    height={layout.barHeight}
                    rx="3"
                    width={mark.bar.width}
                    x={mark.bar.x}
                    y={y}
                  />
                )}
                <text className="fy-data__value" x={mark.textX} y={y + 11}>
                  {mark.text}
                </text>
              </g>
            );
          })}
        </g>
      ))}
    </svg>
  );
}

function Line({ model, layout }: { readonly model: ChartModel; readonly layout: LineLayout }) {
  const count = model.series[0]?.points.length ?? 0;
  const dots = count <= MAX_MARKS;
  return (
    <svg
      aria-label={`Line: ${model.series.map(each => each.name).join(', ')}, ${String(count)} points`}
      className="fy-data__svg"
      fontSize={FONT}
      role="img"
      viewBox={`0 0 ${String(W)} ${String(layout.height)}`}
    >
      {layout.ticks.map(tick => (
        <g key={tick.value}>
          <line
            className="fy-data__grid"
            x1={layout.left}
            x2={layout.left + layout.plot}
            y1={layout.yOf(tick.value)}
            y2={layout.yOf(tick.value)}
          />
          <text className="fy-data__tick" textAnchor="end" x={tick.end} y={tick.y}>
            {tick.text}
          </text>
        </g>
      ))}
      {model.series.map((series, index) => {
        // A gap (an empty cell) breaks the line; a value never becomes a zero.
        const runs: string[][] = [[]];
        for (const point of series.points) {
          if (point.value === undefined) runs.push([]);
          else (runs.at(-1) as string[]).push(`${String(layout.xOf(point.at))},${String(layout.yOf(point.value))}`);
        }
        const end = layout.ends[index];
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
              ? series.points.map(point =>
                  point.value === undefined ? null : (
                    <circle
                      cx={layout.xOf(point.at)}
                      cy={layout.yOf(point.value)}
                      fill={slot(index)}
                      key={point.row}
                      r="3.5"
                    >
                      <title>{`${point.label}: ${series.name} ${withUnit(point.value, model.unit)}`}</title>
                    </circle>
                  ),
                )
              : null}
            {end === undefined ? null : (
              <text className="fy-data__value" x={end.x} y={end.y}>
                {end.text}
              </text>
            )}
          </g>
        );
      })}
      <text className="fy-data__tick" x={layout.left} y={layout.height - 8}>
        {model.first}
      </text>
      {count > 1 ? (
        <text className="fy-data__tick" textAnchor="end" x={layout.left + layout.plot} y={layout.height - 8}>
          {model.last}
        </text>
      ) : null}
    </svg>
  );
}

/** Whether the chart can be drawn with every number whole: a number too long for its label is never cut, the table shows it instead. */
export const chartFits = (table: DataTable, view: ChartView): boolean => {
  const model = chartOf(table, view);
  if ((model.series[0]?.points.length ?? 0) === 0) return true;
  return (model.shape === 'bars' ? barsLayout(model) : lineLayout(model)).fits;
};

export function TopicChart({ table, view }: { readonly table: DataTable; readonly view: ChartView }) {
  const model = chartOf(table, view);
  const total = model.series[0]?.points.length ?? 0;
  const layout =
    model.shape === 'bars'
      ? ({ kind: 'bars', layout: barsLayout(model) } as const)
      : ({ kind: 'line', layout: lineLayout(model) } as const);
  if (total === 0)
    return (
      <p className="fy-topic__muted">
        {model.left > 0
          ? `${String(model.left)} ${model.left === 1 ? 'row has' : 'rows have'} no date or number to place ${model.left === 1 ? 'it' : 'them'} by, so there is nothing to draw. The table has them.`
          : 'There are no rows to draw yet.'}
      </p>
    );
  return (
    <div className="fy-data__chart" data-chart={model.shape}>
      <Legend names={model.series.map(each => each.name)} numbered={layout.layout.numbered} />
      {layout.layout.unitAbove ? <p className="fy-data__unit">{`In ${model.unit}`}</p> : null}
      {layout.kind === 'bars' ? (
        <Bars layout={layout.layout} model={model} />
      ) : (
        <Line layout={layout.layout} model={model} />
      )}
      {model.shape === 'bars' && total > MAX_MARKS ? (
        <p className="fy-topic__muted">{`The picture shows the first ${String(MAX_MARKS)} of ${String(total)} rows; the table has them all.`}</p>
      ) : null}
      {view.unlisted > 0 ? (
        <p className="fy-topic__muted">{`Only the first ${String(model.series.length)} of ${String(model.series.length + view.unlisted)} columns of numbers are drawn; name the ones you want with columns: [...] in the view.`}</p>
      ) : null}
      {model.left > 0 ? (
        <p className="fy-topic__muted">{`${String(model.left)} ${model.left === 1 ? 'row has' : 'rows have'} no date or number to place ${model.left === 1 ? 'it' : 'them'} by and ${model.left === 1 ? 'is' : 'are'} not on the line; the table has ${model.left === 1 ? 'it' : 'them'}.`}</p>
      ) : null}
    </div>
  );
}
