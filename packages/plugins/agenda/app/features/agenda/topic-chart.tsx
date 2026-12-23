/**
 * THE CHART OF A DATA VIEW (topic pages, plan 2): bars or a line, drawn by us in SVG with the app's own series colours (`--viz-1…`).
 * WorkProse keeps every chart a fence asks for as CODE on purpose (work-prose.tsx: no door is lent); this is a different thing, drawn
 * from rows the page parsed itself, never from a payload that carries markup or code.
 *
 * NO LABEL IS EVER CUT. An SVG clips what leaves its box, so no text is given a room picked by hand: the room is worked out from the
 * text that has to go in it (`room`, a generous width per character at the drawing's own font size, which scales with the drawing),
 * the axis numbers get the width of the longest number, the end of a line gets the width of its label, a bar is as long as what is
 * left once its value has its room, a category name wraps onto more lines. If a label cannot hold even then (a series name longer
 * than the drawing), the series name is left out of it and the legend names the series. Every text box was measured against its drawing
 * in a real Chrome at 390 and 1280 px (light and dark) with a long series name and a 6-digit value: see the pull request.
 *
 * Readable without colour: every mark carries its value as text, from two series on each value also says which series it is, and
 * the lines differ in their dashes as well as their colour. A table of the same rows is one tap away (the view's own switch).
 */

import type { DataTable, ViewSpec } from '../../lib/topic-data.ts';
import { type ChartModel, chartOf, withUnit } from '../../lib/topic-data-models.ts';

type ChartView = Extract<ViewSpec, { as: 'chart' }>;

/** More marks than this and the picture is cut, the table has every row. */
const MAX_MARKS = 60;
const DASHES = ['', '6 3', '2 3', '8 3 2 3'] as const;
const slot = (index: number): string => `var(--viz-${String(index + 1)})`;

/** The drawing is 340 units wide and scales to its box; the text is in these units too, so a label fits on every screen. */
const W = 340;
const FONT = 12;
/** A generous width of a character (capitals and wide digits included): a label is never wider than this says. */
const room = (text: string): number => Math.ceil(text.length * FONT * 0.66);
const widest = (texts: readonly string[]): number => Math.max(0, ...texts.map(room));

/** Words wrapped to lines of at most `chars` characters (a word longer than a line is cut into pieces, never lost). */
export const wrapWords = (text: string, chars: number): readonly string[] => {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/u).filter(each => each !== '')) {
    let rest = word;
    while (rest.length > chars) {
      if (line !== '') {
        lines.push(line);
        line = '';
      }
      lines.push(rest.slice(0, chars));
      rest = rest.slice(chars);
    }
    if (line === '') line = rest;
    else if (line.length + 1 + rest.length <= chars) line = `${line} ${rest}`;
    else {
      lines.push(line);
      line = rest;
    }
  }
  if (line !== '') lines.push(line);
  return lines.length === 0 ? [''] : lines;
};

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

/** What a mark says: its value with the unit, and the series name from two series on, unless the name leaves no room. */
const markText = (name: string, value: string, many: boolean, limit: number): string => {
  const full = many ? `${name} ${value}` : value;
  return room(full) <= limit ? full : value;
};

function Bars({ model }: { readonly model: ChartModel }) {
  const first = model.series[0];
  const rows = (first?.points ?? []).slice(0, MAX_MARKS);
  const many = model.series.length > 1;
  const pad = 4;
  const limit = Math.floor(W * 0.55);
  const texts = rows.map((_, at) =>
    model.series.map(series => {
      const value = series.points[at]?.value;
      return markText(series.name, value === undefined ? 'no value' : withUnit(value, model.unit), many, limit);
    }),
  );
  const valueRoom = widest(texts.flat());
  const barMax = Math.max(40, W - pad - valueRoom - 10);
  const span = model.max - model.min || 1;
  const zero = pad + ((0 - model.min) / span) * barMax;
  const x = (value: number): number => pad + ((value - model.min) / span) * barMax;
  const BAR = 14;
  const GAP = 3;
  const chars = Math.max(10, Math.floor((W - 2 * pad) / (FONT * 0.66)));
  let top = 4;
  const laid = rows.map((row, at) => {
    const lines = wrapWords(row.label, chars);
    const start = top;
    top += lines.length * (FONT + 3) + 3 + model.series.length * (BAR + GAP) + 8;
    return { row, at, lines, start };
  });
  const height = top + 2;
  return (
    <svg
      aria-label={`Bars: ${model.series.map(each => each.name).join(', ')}`}
      className="fy-data__svg"
      fontSize={FONT}
      role="img"
      viewBox={`0 0 ${String(W)} ${String(height)}`}
    >
      <line className="fy-data__axis" x1={zero} x2={zero} y1="0" y2={height} />
      {laid.map(({ row, at, lines, start }) => {
        const barsFrom = start + lines.length * (FONT + 3) + 3;
        return (
          <g key={row.row}>
            {lines.map((line, place) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one label are cut from it in order and never reordered
              <text className="fy-data__label" key={place} x={pad} y={start + FONT + place * (FONT + 3)}>
                {line}
              </text>
            ))}
            {model.series.map((series, index) => {
              const value = series.points[at]?.value;
              const y = barsFrom + index * (BAR + GAP);
              const text = texts[at]?.[index] ?? '';
              if (value === undefined)
                return (
                  <text className="fy-data__value" key={series.name} x={zero + 4} y={y + 11}>
                    {text}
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
                    {text}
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

/** End labels pushed apart so no two print over each other: the same order, at least `gap` units between them. */
export const spreadLabels = (
  wanted: readonly number[],
  gap: number,
  floor: number,
  ceiling: number,
): readonly number[] => {
  const order = wanted.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y);
  const placed = order.map(each => each.y);
  for (let at = 0; at < placed.length; at += 1) {
    const before = placed[at - 1];
    placed[at] = Math.max(
      floor,
      before === undefined ? (placed[at] as number) : Math.max(placed[at] as number, before + gap),
    );
  }
  // If the last ones ran past the ceiling, pull them back up (the order is kept).
  for (let at = placed.length - 1; at >= 0; at -= 1) {
    const after = placed[at + 1];
    placed[at] = Math.min(placed[at] as number, after === undefined ? ceiling : after - gap);
  }
  const result: number[] = [];
  order.forEach((each, at) => {
    result[each.index] = placed[at] as number;
  });
  return result;
};

function Line({ model }: { readonly model: ChartModel }) {
  const H = 190;
  const TOP = 14;
  const BOTTOM = 30;
  const many = model.series.length > 1;
  const left = widest(model.ticks.map(tick => tick.text)) + 10;
  const lastOf = (series: (typeof model.series)[number]): { at: number; value: number } | undefined => {
    for (let at = series.points.length - 1; at >= 0; at -= 1) {
      const point = series.points[at];
      if (point !== undefined && point.value !== undefined) return { at: point.at, value: point.value };
    }
    return undefined;
  };
  const ends = model.series.map(series => lastOf(series));
  const endTexts = model.series.map((series, index) => {
    const end = ends[index];
    return end === undefined ? '' : markText(series.name, withUnit(end.value, model.unit), many, Math.floor(W * 0.38));
  });
  const right = widest(endTexts) + 12;
  const plot = W - left - right;
  const span = model.max - model.min || 1;
  const x = (at: number): number => left + at * plot;
  const y = (value: number): number => TOP + (1 - (value - model.min) / span) * (H - TOP - BOTTOM);
  const count = model.series[0]?.points.length ?? 0;
  const dots = count <= MAX_MARKS;
  const wantedY = ends.map(end => (end === undefined ? TOP : y(end.value) + FONT / 3));
  const labelY = spreadLabels(wantedY, FONT + 2, TOP, H - BOTTOM + FONT);
  return (
    <svg
      aria-label={`Line: ${model.series.map(each => each.name).join(', ')}, ${String(count)} points`}
      className="fy-data__svg"
      fontSize={FONT}
      role="img"
      viewBox={`0 0 ${String(W)} ${String(H)}`}
    >
      {model.ticks.map(tick => (
        <g key={tick.value}>
          <line className="fy-data__grid" x1={left} x2={left + plot} y1={y(tick.value)} y2={y(tick.value)} />
          <text className="fy-data__tick" textAnchor="end" x={left - 6} y={y(tick.value) + 4}>
            {tick.text}
          </text>
        </g>
      ))}
      {model.series.map((series, index) => {
        // A gap (an empty cell) breaks the line; a value never becomes a zero.
        const runs: string[][] = [[]];
        for (const point of series.points) {
          if (point.value === undefined) runs.push([]);
          else (runs.at(-1) as string[]).push(`${String(x(point.at))},${String(y(point.value))}`);
        }
        const end = ends[index];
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
                    <circle cx={x(point.at)} cy={y(point.value)} fill={slot(index)} key={point.row} r="3.5">
                      <title>{`${point.label}: ${series.name} ${withUnit(point.value, model.unit)}`}</title>
                    </circle>
                  ),
                )
              : null}
            {end === undefined ? null : (
              <text className="fy-data__value" x={x(end.at) + 8} y={labelY[index]}>
                {endTexts[index]}
              </text>
            )}
          </g>
        );
      })}
      <text className="fy-data__tick" x={left} y={H - 8}>
        {model.first}
      </text>
      {count > 1 ? (
        <text className="fy-data__tick" textAnchor="end" x={left + plot} y={H - 8}>
          {model.last}
        </text>
      ) : null}
    </svg>
  );
}

export function TopicChart({ table, view }: { readonly table: DataTable; readonly view: ChartView }) {
  const model = chartOf(table, view);
  const total = model.series[0]?.points.length ?? 0;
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
      <Legend names={model.series.map(each => each.name)} />
      {model.shape === 'bars' ? <Bars model={model} /> : <Line model={model} />}
      {model.shape === 'bars' && total > MAX_MARKS ? (
        <p className="fy-topic__muted">{`The picture shows the first ${String(MAX_MARKS)} of ${String(total)} rows; the table has them all.`}</p>
      ) : null}
      {model.left > 0 ? (
        <p className="fy-topic__muted">{`${String(model.left)} ${model.left === 1 ? 'row has' : 'rows have'} no date or number to place ${model.left === 1 ? 'it' : 'them'} by and ${model.left === 1 ? 'is' : 'are'} not on the line; the table has ${model.left === 1 ? 'it' : 'them'}.`}</p>
      ) : null}
    </div>
  );
}
