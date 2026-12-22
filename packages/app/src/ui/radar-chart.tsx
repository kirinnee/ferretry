/**
 * A RADAR: two or three things on three or more measures. Its area means nothing, so every value is written in a table
 * under it and every axis says its own outer value. An unknown value is never drawn as 0: the outline breaks there and the
 * table says why. Pointing at, focusing or tapping a name raises that shape.
 */
import { useLit } from './lit.ts';
import { useMotionAllowed } from './use-motion-allowed.ts';

export interface RadarAxis {
  readonly key: string;
  readonly label: string;
  /** The value at the outer edge of this axis; each axis has its own scale. */
  readonly max: number;
  readonly maxText: string;
}

export interface RadarItem {
  readonly key: string;
  readonly label: string;
  /** A CSS colour. */
  readonly tone: string;
  /** One per axis; `null` is unknown. */
  readonly values: readonly (number | null)[];
  /** The exact words for each value, so a `~` or "not recorded" survives. */
  readonly texts: readonly string[];
}

export interface RadarChartProps {
  readonly title: string;
  readonly axes: readonly RadarAxis[];
  /** At most 3 are drawn. */
  readonly items: readonly RadarItem[];
  /** One reference shape (a median), drawn dashed. */
  readonly ring?: Omit<RadarItem, 'key' | 'tone'>;
  readonly note?: string;
  /** For a page whose section heading already names the figure: the name stays for a screen reader only. */
  readonly hideTitle?: boolean;
  /** Leave out the row of names, for a page that already offers the same names as picks (it then sets `lit`). */
  readonly hideNames?: boolean;
  /** Which shape is raised, when the page owns that (its own picks). */
  readonly lit?: string | null;
}

const MAX_ITEMS = 3;
const CENTRE = { x: 150, y: 118 };
const SPAN = 74;

type Point = readonly [number, number];

const angleOf = (index: number, count: number): number => -Math.PI / 2 + (index / count) * 2 * Math.PI;
const at = (index: number, count: number, reach: number): Point => [
  CENTRE.x + Math.cos(angleOf(index, count)) * SPAN * reach,
  CENTRE.y + Math.sin(angleOf(index, count)) * SPAN * reach,
];

/** A label cut into lines of about 12 characters, at spaces. */
const wrap = (label: string): readonly string[] => {
  const lines: string[] = [];
  for (const word of label.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + word.length < 13) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
};

/** Where the shape is drawn: the outline in runs (it breaks at an unknown), closed only when nothing is unknown. */
const outline = (reaches: readonly (number | null)[]): { readonly path: string; readonly closed: boolean } => {
  const count = reaches.length;
  const points = reaches.map((reach, index) => (reach === null ? null : at(index, count, reach)));
  if (points.every(point => point !== null)) {
    return { path: `${points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.join(',')}`).join('')}Z`, closed: true };
  }
  // Start just after an unknown so no run wraps around the start.
  const start = points.indexOf(null) + 1;
  const runs: Point[][] = [[]];
  for (let i = 0; i < count; i++) {
    const point = points[(start + i) % count] ?? null;
    if (point === null) runs.push([]);
    else runs[runs.length - 1]?.push(point);
  }
  // A lone point is drawn as a very short stroke (round caps make it a dot) so it still shows.
  return {
    path: runs
      .filter(run => run.length > 0)
      .map(run => run.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.join(',')}`).join('') + (run.length === 1 ? 'h.1' : ''))
      .join(''),
    closed: false,
  };
};

const reachOf = (axis: RadarAxis, value: number | null): number | null =>
  value === null || !Number.isFinite(value) || !(axis.max > 0) ? null : Math.max(0, Math.min(1, value / axis.max));

export function RadarChart({ title, axes, items, ring, note, hideTitle, hideNames, lit: pageLit }: RadarChartProps) {
  const own = useLit();
  const lit = pageLit === undefined ? own.lit : pageLit;
  const bind = own.bind;
  const motion = useMotionAllowed();
  const shown = items.slice(0, MAX_ITEMS);
  const everyone = ring === undefined ? shown : [...shown, ring];
  const usable = axes.filter((axis, index) => axis.max > 0 && everyone.some(item => item.values[index] != null));
  const drawable = axes.length >= 3 && usable.length >= 3;
  const order = [...shown].sort((a, b) => Number(a.key === lit) - Number(b.key === lit));
  const shape = (item: Omit<RadarItem, 'key' | 'tone'>) =>
    outline(axes.map((axis, index) => reachOf(axis, item.values[index] ?? null)));
  return (
    <figure className="m-0 grid min-w-0 gap-sm [container-type:inline-size]" data-radar="">
      <figcaption className={hideTitle === true ? 'sr-only' : 'text-cell font-semibold text-fg'}>{title}</figcaption>
      {hideNames === true && ring === undefined ? null : (
        <ul className="m-0 flex list-none flex-wrap items-center gap-sm p-0">
          {hideNames === true
            ? null
            : shown.map(item => (
                <li key={item.key}>
                  <button
                    className="inline-flex min-h-[32px] items-center gap-xs rounded-control px-1 text-meta text-fg underline-offset-4 hover:underline focus-visible:outline-focus focus-visible:outline-offset-focus [@media(pointer:coarse)]:min-h-[44px]"
                    data-radar-item={item.key}
                    type="button"
                    {...bind(item.key)}
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block size-2 rounded-xs"
                      style={{ background: item.tone }}
                    />
                    {item.label}
                  </button>
                </li>
              ))}
          {ring === undefined ? null : (
            <li className="inline-flex items-center gap-xs text-meta text-muted">
              <svg aria-hidden="true" className="h-2 w-5" viewBox="0 0 20 8">
                <line stroke="var(--muted)" strokeDasharray="4 3" strokeWidth={1.5} x1={0} x2={20} y1={4} y2={4} />
              </svg>
              {ring.label} (dashed)
            </li>
          )}
        </ul>
      )}
      <div className="grid items-start gap-md [@container(min-width:640px)]:grid-cols-[minmax(280px,20rem)_minmax(0,1fr)]">
        {drawable ? (
          <svg
            aria-hidden="true"
            className="h-auto w-full max-w-[20rem] justify-self-center"
            style={{ minWidth: 280 }}
            viewBox="0 0 300 236"
          >
            {[1 / 3, 2 / 3, 1].map(reach => (
              <polygon
                fill="none"
                key={reach}
                points={axes.map((_, index) => at(index, axes.length, reach).join(',')).join(' ')}
                stroke="var(--border-strong)"
                strokeWidth={0.8}
              />
            ))}
            {axes.map((axis, index) => {
              const [x, y] = at(index, axes.length, 1);
              const [lx, ly] = at(index, axes.length, 1.12);
              const side = Math.abs(lx - CENTRE.x) < 6 ? 'middle' : lx > CENTRE.x ? 'start' : 'end';
              const lines = wrap(axis.label);
              return (
                <g key={axis.key}>
                  <line stroke="var(--border-strong)" strokeWidth={0.8} x1={CENTRE.x} x2={x} y1={CENTRE.y} y2={y} />
                  <text
                    fill="var(--muted)"
                    fontSize={11}
                    textAnchor={side}
                    x={lx}
                    y={ly + (ly < CENTRE.y - SPAN / 2 ? -(lines.length - 1) * 12 : 4)}
                  >
                    {lines.map((line, row) => (
                      <tspan dy={row === 0 ? 0 : 12} key={String(row)} x={lx}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                </g>
              );
            })}
            {ring === undefined ? null : (
              <path d={shape(ring).path} fill="none" stroke="var(--muted)" strokeDasharray="4 3" strokeWidth={1.2} />
            )}
            {order.map(item => {
              const { path, closed } = shape(item);
              return (
                <path
                  d={path}
                  data-radar-shape={item.key}
                  fill={closed ? item.tone : 'none'}
                  fillOpacity={0.14}
                  key={item.key}
                  stroke={item.tone}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={lit === item.key ? 2.6 : 1.8}
                  style={{
                    opacity: lit === null || lit === item.key ? 1 : 0.4,
                    transition: motion ? 'opacity 150ms' : undefined,
                  }}
                />
              );
            })}
          </svg>
        ) : (
          <p className="m-0 text-meta text-muted">
            There are not enough known measures to draw a shape (it needs three); the values are in the table.
          </p>
        )}
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-meta tabular-nums">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                <th className="py-xs pr-sm text-left font-normal text-muted" scope="col">
                  {axes.every(axis => axis.maxText === '') ? 'Measure' : 'Measure · outer edge'}
                </th>
                {everyone.map((item, column) => (
                  <th className="px-xs py-xs text-right font-semibold text-fg" key={String(column)} scope="col">
                    {/* The key: the page's own picks (hideNames) can be scrolled out of sight. */}
                    {column < shown.length ? (
                      <span
                        aria-hidden="true"
                        className="mr-1 inline-block size-2 rounded-xs"
                        style={{ background: shown[column]?.tone }}
                      />
                    ) : null}
                    {item.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {axes.map((axis, index) => (
                <tr className="border-t border-border-soft" key={axis.key}>
                  <th className="py-xs pr-sm text-left font-normal text-fg" scope="row">
                    {axis.label}
                    {axis.maxText === '' ? null : <span className="text-muted"> · {axis.maxText}</span>}
                  </th>
                  {everyone.map((item, column) => (
                    <td className="whitespace-nowrap px-xs py-xs text-right" key={String(column)}>
                      {item.texts[index] ?? 'not known'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {note === undefined ? null : <p className="m-0 text-meta text-muted">{note}</p>}
    </figure>
  );
}
