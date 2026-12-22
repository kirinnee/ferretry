/**
 * A DONUT: the parts of one whole that add up, as a ring beside a list that says every value. The list is the readable
 * form (the ring is a picture of it, hidden from a screen reader) and ends in the total; touching, hovering or focusing a
 * row lights its slice and puts it in the middle. A part of 0 is listed but not drawn, and one part of 100% draws a whole ring.
 */
import { useLit } from './lit.ts';
import { useMotionAllowed } from './use-motion-allowed.ts';
import { vizTone } from './viz-tone.ts';

export interface DonutSlice {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  /** The exact words for the value, so a `~` or an "at least" survives. */
  readonly text: string;
  /** The share as the page already states it elsewhere; computed from the values when left out. */
  readonly share?: string;
  /** No known figure: listed in words and not in the ring, so its mark is a hollow neutral dot, not a colour. */
  readonly unknown?: boolean;
  /** A CSS colour; defaults to the theme's chart colour for its place. */
  readonly tone?: string;
}

export interface DonutChartProps {
  readonly title: string;
  readonly slices: readonly DonutSlice[];
  /** Words for the middle's resting value. */
  readonly format: (value: number) => string;
  readonly centre: { readonly value: number; readonly label: string };
  readonly note?: string;
  /** For a page whose section heading already names the figure: the name stays for a screen reader only. */
  readonly hideTitle?: boolean;
}

/** The middle's text step: a long figure ("≥ $12,345.67") takes a smaller step so it stays inside the ring. */
const middleSize = (text: string): string =>
  text.length > 11 ? 'text-2xs' : text.length > 8 ? 'text-meta' : 'text-cell';

const RADIUS = 40;
const RING = 2 * Math.PI * RADIUS;

/** A share as printed: under 1% but above 0 is "<1%", not "0%". */
export const shareText = (percent: number): string =>
  percent > 0 && percent < 1 ? '<1%' : `${String(Math.round(percent))}%`;

export function DonutChart({ title, slices, format, centre, note, hideTitle }: DonutChartProps) {
  const { lit, bind } = useLit();
  const motion = useMotionAllowed();
  const drawn = slices.filter(slice => slice.value > 0 && Number.isFinite(slice.value));
  const total = drawn.reduce((sum, slice) => sum + slice.value, 0);
  const toneOf = (key: string): string => {
    const at = slices.findIndex(slice => slice.key === key);
    return slices[at]?.tone ?? vizTone(at);
  };
  const share = (slice: DonutSlice): string =>
    slice.share ?? shareText(total > 0 && slice.value > 0 ? (slice.value / total) * 100 : 0);
  const focused = slices.find(slice => slice.key === lit);
  const middle = focused === undefined ? format(centre.value) : focused.text;
  let offset = 0;
  return (
    <figure className="m-0 grid min-w-0 max-w-[620px] gap-sm [container-type:inline-size]" data-donut="">
      <figcaption className={hideTitle === true ? 'sr-only' : 'text-cell font-semibold text-fg'}>{title}</figcaption>
      <div className="grid justify-items-center gap-md [@container(min-width:480px)]:grid-cols-[auto_minmax(0,1fr)] [@container(min-width:480px)]:items-center [@container(min-width:480px)]:justify-items-stretch">
        {total > 0 && (
          <div aria-hidden="true" className="relative size-36 shrink-0">
            <svg aria-hidden="true" className="size-full" viewBox="0 0 100 100">
              {drawn.map(slice => {
                const length = (slice.value / total) * RING;
                const start = offset;
                offset += length;
                return (
                  <circle
                    cx={50}
                    cy={50}
                    data-slice={slice.key}
                    fill="none"
                    key={slice.key}
                    r={RADIUS}
                    stroke={toneOf(slice.key)}
                    strokeDasharray={`${String(length)} ${String(RING - length)}`}
                    strokeDashoffset={-start}
                    strokeWidth={lit === slice.key ? 17 : 14}
                    style={{
                      opacity: lit === null || lit === slice.key ? 1 : 0.35,
                      transition: motion ? 'opacity 150ms, stroke-width 150ms' : undefined,
                    }}
                    transform="rotate(-90 50 50)"
                    {...bind(slice.key)}
                  />
                );
              })}
            </svg>
            {/* pointer-events-none: this layer covers the ring, and a slice under it could not be hovered or tapped. */}
            <div
              className="pointer-events-none absolute inset-0 grid place-content-center px-[22%] text-center"
              data-donut-centre=""
            >
              <span className={`${middleSize(middle)} font-semibold tabular-nums text-fg`}>{middle}</span>
              <span className="text-meta text-muted">{focused === undefined ? centre.label : focused.label}</span>
            </div>
          </div>
        )}
        <ul className="m-0 grid w-full min-w-0 list-none gap-px p-0">
          {slices.map(slice => (
            <li key={slice.key}>
              <button
                className="grid min-h-[32px] w-full grid-cols-[auto_minmax(0,1fr)_auto_3rem] items-center gap-x-sm rounded-control px-1 text-left text-meta text-fg focus-visible:outline-focus focus-visible:outline-offset-focus [@media(pointer:coarse)]:min-h-[44px]"
                data-donut-row={slice.key}
                type="button"
                {...bind(slice.key)}
                style={{ background: lit === slice.key ? 'var(--surface-2)' : undefined }}
              >
                <span
                  aria-hidden="true"
                  className="inline-block size-2 rounded-xs"
                  style={
                    slice.unknown === true
                      ? { border: '1.5px solid var(--fg-soft)' }
                      : { background: toneOf(slice.key) }
                  }
                />
                <span className="min-w-0 break-words">{slice.label}</span>
                <span className="tabular-nums">{slice.text}</span>
                <span className="text-right tabular-nums text-muted">{share(slice)}</span>
              </button>
            </li>
          ))}
          {total > 0 && (
            <li
              className="grid grid-cols-[auto_minmax(0,1fr)_auto_3rem] gap-x-sm border-t border-border-soft px-1 pt-xs text-meta font-semibold text-fg"
              data-donut-total=""
            >
              <span aria-hidden="true" className="size-2" />
              <span>Total · {centre.label}</span>
              <span className="tabular-nums">{format(centre.value)}</span>
              <span />
            </li>
          )}
        </ul>
      </div>
      {total > 0 ? null : (
        <p className="m-0 text-meta text-muted">
          {slices.some(slice => slice.unknown === true) ? 'Every known part is zero' : 'Every part is zero'}, so there
          is no ring to draw.
        </p>
      )}
      {note === undefined ? null : <p className="m-0 text-meta text-muted">{note}</p>}
    </figure>
  );
}
