/**
 * ONE LANE OF THE TIMELINE CHART: the bars of one row of the picture, stacked where they overlap.
 *
 * It is ONE tab stop however many bars it holds: the lane is a listbox and the arrow keys move a bar-sized cursor along it
 * (`aria-activedescendant`), so a ferret with 1,500 bars costs one Tab, not 1,500. Pointing and tapping are read once, on
 * the lane, from the bar under the pointer: a bar carries no handler of its own.
 */
import { type KeyboardEvent, type PointerEvent, memo, useMemo } from 'react';
import {
  barText,
  laneSummary,
  orderedBars,
  packRows,
  stepIndex,
  type TimelineBar,
  type TimelineLane,
  type TimelineWindow,
  windowSpan,
} from './timeline-chart-model.ts';

const ROW_PX = 27;

export interface TimelineLaneViewProps {
  readonly lane: TimelineLane;
  readonly window: TimelineWindow;
  readonly lanePx: number;
  readonly chartId: string;
  readonly formatSpan: (length: number) => string;
  /** The bar the keyboard cursor is on, and the bar the readout is describing. */
  readonly activeKey: string | undefined;
  readonly shownKey: string | undefined;
  readonly dimGroup: string | null;
  readonly onPoint: (key: string | undefined) => void;
  readonly onPick: (bar: TimelineBar) => void;
  /** The cursor moved to `bar` (the chart brings it into the window). */
  readonly onCursor: (laneKey: string, bar: TimelineBar) => void;
  readonly onFocusLane: (laneKey: string, focused: boolean) => void;
  readonly byKey: ReadonlyMap<string, TimelineBar>;
}

const idOf = (chartId: string, key: string): string => `${chartId}-${key}`;

const barAt = (event: { readonly target: EventTarget }, byKey: ReadonlyMap<string, TimelineBar>) => {
  const mark = (event.target as Element | null)?.closest?.('[data-tl-bar]');
  const key = mark?.getAttribute('data-tl-bar');
  return key === null || key === undefined ? undefined : byKey.get(key);
};

const LaneName = ({ lane }: { readonly lane: TimelineLane }) => (
  <>
    <span className="fy-tl-name-long">{lane.label}</span>
    <span className="fy-tl-name-short">{lane.short ?? lane.label}</span>
  </>
);

function LaneView(props: TimelineLaneViewProps) {
  const { lane, window, lanePx, chartId, formatSpan, activeKey, shownKey, dimGroup, byKey } = props;
  const bars = useMemo(() => orderedBars(lane.bars), [lane.bars]);
  const rows = useMemo(() => packRows(bars), [bars]);
  const summary = useMemo(() => laneSummary(lane, formatSpan), [lane, formatSpan]);
  const rowCount = rows.reduce((most, row) => Math.max(most, row + 1), 1);
  const span = windowSpan(window);
  // A pan moves `from` and `to` together, and float noise in their difference must not count as a zoom.
  const spanKey = Number(span.toPrecision(6));
  const cursor = bars.find(bar => bar.key === activeKey);

  // THE BARS ARE DRAWN WHEN WHAT THEY SAY CHANGES, NOT WHEN THE WINDOW MOVES. A bar's place is CSS arithmetic on its own `--f` and
  // `--t` and the lane's `--from` and `--span` (timeline-chart.css), so a pan or a zoom is two style writes on the lane and the browser
  // moves every bar, with no work in React. The words on a bar depend on how wide it is, so they are worked out again when the span
  // changes (a zoom), never on a pan, when the window's `from` alone moves.
  // Only the bars near the window are drawn: the window and one window's width either side of it, in steps of one window, so a pan
  // inside that stretch draws nothing new and a long ferret never lays out thousands of bars far off screen.
  const step = spanKey > 0 ? spanKey : 1;
  const first = Math.floor(window.from / step) * step - step;
  const last = first + step * 4;
  const drawn = useMemo(
    () =>
      bars.map((bar, index) => {
        if (bar.to <= first || bar.from >= last) return null;
        const text = barText(bar, ((bar.to - bar.from) / spanKey) * lanePx);
        return (
          <div
            aria-label={bar.readout.replaceAll('\n', '. ')}
            aria-selected={bar.key === activeKey}
            className="fy-tl-bar"
            data-active={bar.key === activeKey ? '' : undefined}
            data-dim={bar.dim === true || (dimGroup !== null && bar.group !== dimGroup) ? '' : undefined}
            data-failed={bar.failed === true ? '' : undefined}
            data-on={bar.key === shownKey ? '' : undefined}
            data-striped={bar.striped === true ? '' : undefined}
            data-tl-bar={bar.key}
            id={idOf(chartId, bar.key)}
            key={bar.key}
            role="option"
            tabIndex={-1}
            style={{
              top: 3 + (rows[index] ?? 0) * ROW_PX,
              ['--f' as string]: bar.from,
              ['--t' as string]: bar.to,
              ['--c' as string]: bar.tone,
            }}
          >
            {text}
          </div>
        );
      }),
    [bars, rows, spanKey, first, last, lanePx, activeKey, shownKey, dimGroup, chartId],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (bars.length === 0) return;
    const at = cursor === undefined ? -1 : bars.indexOf(cursor);
    if (event.key === 'Enter' || event.key === ' ') {
      if (cursor === undefined) return;
      event.preventDefault();
      props.onPick(cursor);
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    // With no cursor yet the walk starts at the first bar on screen, not at the far end of a long lane.
    const first = Math.max(
      0,
      bars.findIndex(bar => bar.to > window.from && bar.from < window.to),
    );
    const next = stepIndex(bars.length, at, event.key, first);
    const bar = bars[next];
    if (bar !== undefined) props.onCursor(lane.key, bar);
  };

  const pointed = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.pointerType !== 'mouse') return;
    props.onPoint(barAt(event, byKey)?.key);
  };

  return (
    <div className="fy-tl-lane" data-tl-lane={lane.key}>
      <b
        className="fy-tl-lane-name"
        style={lane.indent === undefined ? undefined : { ['--indent' as string]: lane.indent }}
        title={lane.title ?? lane.label}
      >
        {lane.onOpen === undefined ? (
          <LaneName lane={lane} />
        ) : (
          <button aria-label={lane.title} className="fy-tl-name-open" onClick={lane.onOpen} type="button">
            <LaneName lane={lane} />
          </button>
        )}
      </b>
      <div
        aria-activedescendant={cursor === undefined ? undefined : idOf(chartId, cursor.key)}
        aria-label={summary}
        aria-orientation="horizontal"
        className="fy-tl-bars"
        onBlur={() => props.onFocusLane(lane.key, false)}
        onClick={event => {
          const bar = barAt(event, byKey);
          if (bar !== undefined) props.onPick(bar);
        }}
        onFocus={() => props.onFocusLane(lane.key, true)}
        onKeyDown={onKeyDown}
        onPointerLeave={() => props.onPoint(undefined)}
        onPointerMove={pointed}
        role="listbox"
        style={{ height: rowCount * ROW_PX + 6, ['--from' as string]: window.from, ['--span' as string]: span }}
        tabIndex={0}
      >
        {drawn}
      </div>
    </div>
  );
}

/** Re-drawn only when its own inputs change: a bar hovered in another lane does not redraw 1,500 bars here. */
export const TimelineLaneView = memo(LaneView);
