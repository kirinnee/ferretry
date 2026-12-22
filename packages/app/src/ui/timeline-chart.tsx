/**
 * A TIMELINE: lanes of bars along one axis, with a strip over the whole length, the part on screen marked on it, and a line
 * under the chart that says what the bar pointed at is. It is generic: bars carry their own words, colours and readout, and
 * the chart knows nothing of what they measure (the caller says how an offset and a length are spelled).
 *
 * Looking around: drag the strip (pointer, touch or arrow keys), the buttons (earlier, zoom out, zoom in, later, Fit), a tap
 * or Enter on a bar zooms to it, Escape goes back one zoom, a pinch or ctrl/⌘ + wheel zooms. A plain wheel and a vertical
 * swipe still scroll the page. The caller owns the window (`window`, `onWindow`), so it can read finer data for it.
 *
 * Nothing is told by colour alone: striped means waiting, ✕ means failed (both in the legend). Colours are the caller's tokens.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { useTimelineGestures } from './timeline-chart-gestures.ts';
import { TimelineLaneView } from './timeline-chart-lane.tsx';
import {
  axisTicks,
  clampWindow,
  dragOverview,
  droppedTicks,
  grabOffset,
  isWhole,
  overviewBlocks,
  panWindow,
  revealBar,
  CROWDED_FROM,
  crowding,
  type OverviewBar,
  type TimelineBar,
  type TimelineLane,
  type TimelineWindow,
  windowOnBar,
  windowSpan,
  zoomWindow,
} from './timeline-chart-model.ts';
import './timeline-chart.css';
import { useElementWidth } from './timeline-chart-width.ts';
import { useMotionAllowed } from './use-motion-allowed.ts';

export type { OverviewBar, TimelineBar, TimelineLane, TimelineWindow } from './timeline-chart-model.ts';
export { clampWindow, isWhole, windowOnBar } from './timeline-chart-model.ts';
export { useElementWidth } from './timeline-chart-width.ts';

export interface TimelineChartProps {
  /** What the chart is, for a screen reader ("Timeline of what the ferret was doing"). */
  readonly title: string;
  readonly lanes: readonly TimelineLane[];
  /** The whole axis, from 0. */
  readonly length: number;
  readonly window: TimelineWindow;
  readonly onWindow: (window: TimelineWindow) => void;
  /** How a place on the axis is written (a time of day, an amount). */
  readonly formatAxis: (offset: number) => string;
  /** How a length on the axis is written (a duration, an amount). */
  readonly formatSpan: (length: number) => string;
  /** The narrowest window a zoom reaches; default a thousandth of the axis. */
  readonly minSpan?: number;
  /** Bars of every other group are dimmed. */
  readonly dimGroup?: string | null;
  /** What the strip over the whole length is drawn from, when that is not the first lane (a chart that draws a finer picture of part of it); `false`: no strip. */
  readonly overview?: readonly OverviewBar[] | false;
  /** What the range line calls the whole length when all of it is in view (default "All of it"). */
  readonly wholeWord?: string;
  /** Say what solid, striped and ✕ mean under the chart (default); a chart that draws none of them leaves it off. */
  readonly legend?: boolean;
  /** The line shown when most bars on screen are too thin to read. */
  readonly crowded?: string;
  /** What the readout says before any bar is pointed at. */
  readonly idle?: string;
  /** Asked for when the person picks a bar (tap or Enter): the chart has already zoomed to it. */
  readonly onPick?: (bar: TimelineBar) => void;
  /** A bar to describe in the readout from outside (a row of a list on the page); the caller moves the window itself. */
  readonly reveal?: { readonly key: string; readonly n: number };
}

const LEGEND = [
  { mark: 'solid', word: 'solid: working' },
  { mark: 'striped', word: 'striped: waiting' },
  { mark: 'failed', word: '✕ failed' },
] as const;

export function TimelineChart(props: TimelineChartProps) {
  const { lanes, length, onWindow, formatAxis, formatSpan, onPick, reveal } = props;
  const minSpan = props.minSpan ?? Math.max(1, length / 1000);
  const idle = props.idle ?? 'Point at a bar, or tap it to zoom in.';
  const chartId = useId().replaceAll(':', '');
  const motion = useMotionAllowed();
  const window = useMemo(() => clampWindow(props.window, length, minSpan), [props.window, length, minSpan]);
  const [hover, setHover] = useState<string | undefined>(undefined);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [cursor, setCursor] = useState<Readonly<Record<string, string>>>({});
  const [focusLane, setFocusLane] = useState<string | undefined>(undefined);
  const trail = useRef<TimelineWindow[]>([]);
  const area = useRef<HTMLDivElement | null>(null);
  const strip = useRef<HTMLDivElement | null>(null);
  const grab = useRef<number | undefined>(undefined);
  const lanePx = useElementWidth(area);
  const axis = useRef<HTMLDivElement | null>(null);
  const [dropped, setDropped] = useState<readonly number[]>([]);

  const byKey = useMemo(() => new Map(lanes.flatMap(lane => lane.bars.map(bar => [bar.key, bar] as const))), [lanes]);
  const blocks = useMemo(
    () => overviewBlocks(props.overview === false ? [] : (props.overview ?? lanes[0]?.bars ?? []), length),
    [props.overview, lanes, length],
  );

  const remember = useCallback((): void => {
    const last = trail.current.at(-1);
    if (last?.from !== window.from || last.to !== window.to) trail.current = [...trail.current.slice(-19), window];
  }, [window]);
  const zoomed = useCallback(
    (next: TimelineWindow): void => {
      remember();
      onWindow(clampWindow(next, length, minSpan));
    },
    [length, minSpan, onWindow, remember],
  );
  const pickBar = useCallback(
    (bar: TimelineBar): void => {
      setPicked(bar.key);
      // The lane's cursor goes where the tap landed, so the readout and the next arrow key start from this bar.
      const owner = lanes.find(lane => lane.bars.includes(bar));
      if (owner !== undefined) setCursor(previous => ({ ...previous, [owner.key]: bar.key }));
      zoomed(windowOnBar(bar, length, minSpan));
      onPick?.(bar);
    },
    [lanes, length, minSpan, onPick, zoomed],
  );

  // A bar named from outside (the page's list of longest waits) is zoomed to and described, once per request.
  const revealKey = reveal?.key;
  const revealN = reveal?.n;
  const seen = useRef(0);
  useEffect(() => {
    const asked = revealKey === undefined ? undefined : byKey.get(revealKey);
    if (asked === undefined || revealN === undefined || revealN === seen.current) return;
    seen.current = revealN;
    setPicked(asked.key);
  }, [revealKey, revealN, byKey]);

  const gestures = useTimelineGestures(area, { window, length, minSpan, lanePx, onWindow, remember });

  const shownKey = hover ?? (focusLane === undefined ? undefined : cursor[focusLane]) ?? picked;
  const shown = shownKey === undefined ? undefined : byKey.get(shownKey);
  const whole = isWhole(window, length);
  const crowd = useMemo(() => crowding(lanes[0]?.bars ?? [], window, lanePx), [lanes, window, lanePx]);
  const tooMany = crowd.all >= CROWDED_FROM && crowd.thin * 2 > crowd.all;
  const span = windowSpan(window);
  // As many labels as fit side by side with room between them, judged by the longest the axis will write.
  const labelPx = Math.max(formatAxis(window.from).length, formatAxis(window.to).length) * 6.6 + 24;
  const ticks = axisTicks(window, lanePx > 0 ? Math.max(1, Math.min(6, Math.floor(lanePx / labelPx) - 1)) : 6);

  // Axis labels are measured as drawn and the ones that would touch are left out (they stay in the layout, so what is measured stays true).
  const tickKey = `${ticks.join(',')}|${String(lanePx)}`;
  useLayoutEffect(() => {
    const row = axis.current;
    if (row === null || tickKey === '') return;
    const base = row.getBoundingClientRect().left;
    const boxes = [...row.children].map(child => {
      const box = child.getBoundingClientRect();
      return { left: box.left - base, right: box.right - base };
    });
    const next = droppedTicks(boxes, 10);
    setDropped(previous => (previous.join() === next.join() ? previous : next));
  }, [tickKey]);

  const onCursor = useCallback(
    (laneKey: string, bar: TimelineBar): void => {
      setCursor(previous => ({ ...previous, [laneKey]: bar.key }));
      onWindow(revealBar(window, length, bar));
    },
    [length, onWindow, window],
  );
  const onFocusLane = useCallback(
    (laneKey: string, focused: boolean): void =>
      setFocusLane(previous => (focused ? laneKey : previous === laneKey ? undefined : previous)),
    [],
  );

  const root = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape') return;
    const back = trail.current.at(-1);
    if (back !== undefined) {
      trail.current = trail.current.slice(0, -1);
      onWindow(clampWindow(back, length, minSpan));
    } else if (!whole) onWindow({ from: 0, to: length });
    else return;
    event.preventDefault();
  };

  const overviewAt = (event: PointerEvent<HTMLDivElement>): number => {
    const box = strip.current?.getBoundingClientRect();
    return box === undefined || box.width === 0 ? 0 : Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
  };
  const overviewKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = span / 4;
    const next =
      event.key === 'ArrowLeft'
        ? panWindow(window, length, -step)
        : event.key === 'ArrowRight'
          ? panWindow(window, length, step)
          : event.key === 'Home'
            ? panWindow(window, length, -length)
            : event.key === 'End'
              ? panWindow(window, length, length)
              : event.key === 'ArrowUp' || event.key === '+' || event.key === '='
                ? zoomWindow(window, length, 0.5, minSpan)
                : event.key === 'ArrowDown' || event.key === '-'
                  ? zoomWindow(window, length, 2, minSpan)
                  : undefined;
    if (next === undefined) return;
    event.preventDefault();
    if (
      event.key === 'ArrowUp' ||
      event.key === '+' ||
      event.key === '=' ||
      event.key === 'ArrowDown' ||
      event.key === '-'
    )
      zoomed(next);
    else onWindow(next);
  };

  return (
    <section
      aria-label={props.title}
      className="fy-tl"
      data-motion={motion ? '' : undefined}
      data-timeline=""
      onKeyDown={root}
    >
      <div className="fy-tl-bar-row">
        <span className="fy-tl-range" data-timeline-range="">
          {whole
            ? `${props.wholeWord ?? 'All of it'}: ${formatAxis(0)} to ${formatAxis(length)}`
            : `${formatAxis(window.from)} to ${formatAxis(window.to)}`}
        </span>
        <span className="fy-tl-zoom">
          <button
            aria-label="Earlier"
            disabled={window.from <= 0}
            onClick={() => onWindow(panWindow(window, length, -span / 2))}
            type="button"
          >
            ‹
          </button>
          <button
            aria-label="Zoom out"
            disabled={whole}
            onClick={() => zoomed(zoomWindow(window, length, 2, minSpan))}
            type="button"
          >
            −
          </button>
          <button
            aria-label="Zoom in"
            disabled={span <= minSpan}
            onClick={() => zoomed(zoomWindow(window, length, 0.5, minSpan))}
            type="button"
          >
            +
          </button>
          <button
            aria-label="Later"
            disabled={window.to >= length}
            onClick={() => onWindow(panWindow(window, length, span / 2))}
            type="button"
          >
            ›
          </button>
          <button disabled={whole} onClick={() => zoomed({ from: 0, to: length })} type="button">
            Fit
          </button>
        </span>
      </div>
      {props.overview === false ? null : (
        <div
          aria-label="The part of the timeline on screen. Arrow keys move it, up and down zoom."
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={Math.round(((window.from + window.to) / 2 / Math.max(length, 1)) * 100)}
          aria-valuetext={`${formatAxis(window.from)} to ${formatAxis(window.to)}`}
          className="fy-tl-overview"
          onKeyDown={overviewKey}
          onPointerDown={event => {
            const at = overviewAt(event);
            grab.current = grabOffset(window, length, at);
            event.currentTarget.setPointerCapture?.(event.pointerId);
            onWindow(dragOverview(window, length, at, grab.current));
          }}
          onPointerMove={event => {
            if (event.buttons === 0 && event.pointerType === 'mouse') return;
            if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return;
            onWindow(dragOverview(window, length, overviewAt(event), grab.current));
          }}
          ref={strip}
          role="slider"
          tabIndex={0}
        >
          {blocks.map(block => (
            <i
              aria-hidden="true"
              className="fy-tl-block"
              data-alt={block.alt ? '' : undefined}
              data-striped={block.striped ? '' : undefined}
              key={`${String(block.x)}:${block.tone}`}
              style={{
                left: `${String(block.x / 10)}%`,
                width: `${String(block.width / 10)}%`,
                ['--c' as string]: block.tone,
              }}
            />
          ))}
          <span
            aria-hidden="true"
            className="fy-tl-window"
            style={{
              left: `${String((window.from / Math.max(length, 1)) * 100)}%`,
              width: `${String((span / Math.max(length, 1)) * 100)}%`,
            }}
          />
        </div>
      )}
      {tooMany ? (
        <p className="fy-tl-hint" data-timeline-crowded="">
          {props.crowded ?? 'Too many to read. Zoom in.'}
        </p>
      ) : null}
      <div className="fy-tl-axis" aria-hidden="true" ref={axis}>
        {ticks.map((tick, index) => (
          <span
            data-edge={index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : undefined}
            data-hidden={dropped.includes(index) ? '' : undefined}
            key={tick}
            style={{ left: `${String(((tick - window.from) / span) * 100)}%` }}
          >
            {formatAxis(tick)}
          </span>
        ))}
      </div>
      <div
        className="fy-tl-lanes"
        onClickCapture={event => {
          if (gestures.wasDragged()) event.stopPropagation();
        }}
        onPointerCancel={gestures.onPointerEnd}
        onPointerDown={gestures.onPointerDown}
        onPointerMove={gestures.onPointerMove}
        onPointerUp={gestures.onPointerEnd}
        ref={area}
      >
        {lanes.map(lane => (
          <TimelineLaneView
            activeKey={cursor[lane.key]}
            byKey={byKey}
            chartId={chartId}
            dimGroup={props.dimGroup ?? null}
            formatSpan={formatSpan}
            key={lane.key}
            lane={lane}
            lanePx={lanePx}
            onCursor={onCursor}
            onFocusLane={onFocusLane}
            onPick={pickBar}
            onPoint={setHover}
            shownKey={shownKey}
            window={window}
          />
        ))}
      </div>
      <p className="fy-tl-read" data-timeline-readout="">
        {shown === undefined ? (
          <span className="fy-tl-idle">{idle}</span>
        ) : (
          shown.readout.split('\n').map((line, index) => (
            <span className={index === 0 ? 'fy-tl-first' : 'fy-tl-rest'} key={line}>
              {line}
            </span>
          ))
        )}
      </p>
      {props.legend === false ? null : (
        <ul aria-label="How bars are drawn" className="fy-tl-legend">
          {LEGEND.map(item => (
            <li data-mark={item.mark} key={item.mark}>
              <span aria-hidden="true" className="fy-tl-swatch" />
              {item.word}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
