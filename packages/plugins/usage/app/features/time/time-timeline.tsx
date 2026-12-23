import { clampWindow, isWhole, SegmentedChoice, TimelineChart, type TimelineWindow } from '@ferretry/app/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TimeAnalysis, TimeKind } from '../../../contract/index.ts';
import { usdText } from '../context/format.ts';
import { FlameChart, type FlameView } from './flame-chart.tsx';
import { FlameFilters } from './flame-filters.tsx';
import {
  buildAddedUp,
  buildBeside,
  buildInOrder,
  commandsPresent,
  type FlameMode,
  type Filters,
  keepNames,
  kindsWithOther,
  markClipped,
  crumbsOfWindow,
  crumbsOfZoom,
  effectiveZoom,
  zoomView,
  type ZoomTarget,
} from './flame-model.ts';
import { useKeptNames } from './use-kept-names.ts';
import { clockStyle, clockText } from './format.ts';
import { costTimeline } from './time-model.ts';
import type { TimeUnit } from './time-model.ts';

/** The narrowest stretch a zoom reaches on the time axis. */
const MIN_SPAN_MS = 1_000;

/** Does a finer read cover the window on screen? Then it is the picture to draw; otherwise the whole one is, until it arrives. */
export const covers = (read: TimeAnalysis | undefined, window: TimelineWindow): read is TimeAnalysis =>
  read !== undefined && read.window.from <= window.from + 1 && read.window.to >= window.to - 1;

const MODES = [
  { value: 'added', label: 'Added up' },
  { value: 'order', label: 'In order' },
] as const;

/** Time by kind from a set of rows or totals, for the filter's figures. */
const sumBy = <T extends { readonly kind: TimeKind; readonly ms: number }>(
  rows: readonly T[],
): ReadonlyMap<TimeKind, number> => {
  const out = new Map<TimeKind, number>();
  for (const row of rows) out.set(row.kind, (out.get(row.kind) ?? 0) + row.ms);
  return out;
};

/**
 * THE TIMELINE of one ferret: what it was doing (and, under it, what ran beside it) along its own length, or, for Token
 * cost, what each turn and each part of it cost along the money spent. The caller owns the window and the finer read.
 */
export function TimeTimeline({
  analysis,
  picture,
  unit,
  zone,
  window,
  onWindow,
  dimGroup,
  reveal,
  onRevealed,
  partial,
  mode,
  onMode,
  left,
  onLeft,
}: {
  readonly analysis: TimeAnalysis;
  /** The read that draws the bars: a finer one for the window when it has arrived, else the whole one. */
  readonly picture: TimeAnalysis;
  readonly unit: TimeUnit;
  readonly zone: string;
  readonly window: TimelineWindow;
  readonly onWindow: (window: TimelineWindow) => void;
  readonly dimGroup: string | null;
  readonly reveal: { readonly key: string; readonly n: number } | undefined;
  /** The chart lit the jump's bar (its number): the page does not hand the same jump over again. */
  readonly onRevealed: (n: number) => void;
  /** Only the first part of the ferret was read: the range says so instead of "All of it". */
  readonly partial: boolean;
  /** In order, or added up (which needs the daemon's exact sum: the page asks for it while this is chosen). */
  readonly mode: FlameMode;
  readonly onMode: (mode: FlameMode) => void;
  /** What the person has ticked off; the same for every picture on the page. */
  readonly left: Filters;
  readonly onLeft: (next: Filters) => void;
}) {
  // What was tapped in Added up: a frame (its id) or a group of thin bars (its first and last id), never a range that is found again.
  const [zoom, setZoom] = useState<ZoomTarget | undefined>(undefined);
  const zoomId = zoom?.ids.length === 1 ? zoom.ids[0] : undefined;
  const startMs = analysis.startedAt === null ? 0 : Date.parse(analysis.startedAt);
  const clockAt = useCallback(
    (offset: number, seconds: boolean): string =>
      clockText(startMs + offset, zone, { seconds, day: dayCrossed(startMs, analysis.wallMs, zone) }),
    [startMs, analysis.wallMs, zone],
  );
  // The old strip chart draws the cost only: Duration is the flame chart, so nothing of it is made on a refresh.
  const cost = useMemo(
    () => (unit === 'cost' ? costTimeline(analysis, clockAt) : undefined),
    [unit, analysis, clockAt],
  );
  const axis = useCallback(
    (offset: number): string => {
      if (unit === 'cost') return usdText(offset);
      const style = clockStyle(startMs, startMs + analysis.wallMs, window.to - window.from, zone);
      return clockText(startMs + offset, zone, style);
    },
    [unit, startMs, analysis.wallMs, window, zone],
  );
  const isTime = unit === 'time';
  const part = useMemo(() => ({ from: window.from, to: window.to }), [window.from, window.to]);
  const drawnOrder = useMemo(
    () => (isTime ? buildInOrder(picture.main, left, part, { from: 0, to: analysis.wallMs }) : undefined),
    [isTime, picture.main, left, part, analysis.wallMs],
  );
  // a name the reader has zoomed to stays on screen when a later read pours it into "other" (the sum does not change)
  const keep = useCallback(
    (next: TimeAnalysis['breakdown'], previous: TimeAnalysis['breakdown'] | undefined) =>
      next === undefined ? next : [...keepNames(next, previous, zoomId)],
    [zoomId],
  );
  const breakdown = useKeptNames(analysis.breakdown, keep);
  const added = useMemo(
    () => (isTime && mode === 'added' && breakdown !== undefined ? buildAddedUp(breakdown, left) : undefined),
    [isTime, mode, breakdown, left],
  );
  // a zoom whose frame has gone (its kind ticked off, its name poured into "other") is no zoom: all of it is shown and said
  const addedZoomView = added === undefined ? undefined : zoomView(added, zoom);
  const addedView: FlameView | undefined =
    added === undefined ? undefined : (addedZoomView ?? { lo: added.from, hi: added.to });
  const addedCrumbs = useMemo(() => (added === undefined ? [] : crumbsOfZoom(added, zoom)), [added, zoom]);
  // When a read has broken a group up (another bar came between its bars), the zoom is its parent's FROM NOW ON: a later read that puts the
  // bars side by side again must not zoom in by itself.
  useEffect(() => {
    if (added === undefined || zoom === undefined) return;
    const now = effectiveZoom(added, zoom);
    if (now !== undefined && (now.ids.length !== zoom.ids.length || now.ids.some((id, at) => id !== zoom.ids[at])))
      setZoom(now);
  }, [added, zoom]);
  // In order, the way back is made of the frames of the WHOLE picture: the ones drawn are cut to the window, so every parent has its range.
  const whole = useMemo(() => ({ from: 0, to: analysis.wallMs }), [analysis.wallMs]);
  const wholeOrder = useMemo(
    () =>
      isTime && mode === 'order' && !isWhole(window, analysis.wallMs)
        ? buildInOrder(analysis.main, left, whole)
        : undefined,
    [isTime, mode, window, analysis.wallMs, analysis.main, left, whole],
  );
  const order = useMemo(
    () => (drawnOrder === undefined ? undefined : markClipped(drawnOrder, wholeOrder)),
    [drawnOrder, wholeOrder],
  );
  const orderCrumbs = useMemo(
    () => (wholeOrder === undefined ? [] : crumbsOfWindow(wholeOrder, { lo: window.from, hi: window.to })),
    [wholeOrder, window],
  );
  const beside = useMemo(() => buildBeside(picture.beside, left, part), [picture.beside, left, part]);
  const kindMs = useMemo(
    () => (mode === 'added' && breakdown !== undefined ? sumBy(breakdown) : sumBy(picture.totals)),
    [mode, breakdown, picture.totals],
  );
  const commands = useMemo(
    () =>
      commandsPresent(mode === 'added' && breakdown !== undefined ? breakdown : [...picture.main, ...picture.beside]),
    [mode, breakdown, picture.main, picture.beside],
  );
  const commandMs = useMemo(() => {
    const out = new Map<string, number>();
    if (mode === 'added')
      for (const row of breakdown ?? [])
        if (row.command !== undefined) out.set(row.command, (out.get(row.command) ?? 0) + row.ms);
    return out;
  }, [mode, breakdown]);
  // a command whose kind has an "other" cell is a floor; short stretches (an "other" cell, a folded span) may hold some of a command left out
  const floorKinds = useMemo(() => kindsWithOther(mode === 'added' ? (breakdown ?? []) : []), [mode, breakdown]);
  const atLeast = useMemo(
    () =>
      new Set(
        mode === 'added'
          ? (breakdown ?? []).flatMap(row =>
              row.command !== undefined && floorKinds.has(row.kind) ? [row.command] : [],
            )
          : [],
      ),
    [mode, breakdown, floorKinds],
  );
  const shortMayHold = mode === 'added' ? floorKinds.size > 0 : picture.main.some(span => span.folded !== undefined);
  const filters = (
    <FlameFilters
      atLeast={atLeast}
      commandMs={commandMs}
      commands={commands}
      kindMs={kindMs}
      left={left}
      onChange={onLeft}
      shortMayHold={shortMayHold}
    />
  );
  if (isTime)
    return (
      <>
        <div className="fy-fl-modes">
          <SegmentedChoice
            label="How to draw the time"
            layout="fit"
            onChange={onMode}
            options={MODES}
            size="sm"
            value={mode}
          />
          {mode === 'added' ? (
            <span className="tm-mut" data-flame-whole="">
              Added up covers the whole time, not the part you zoomed to. Failures are in In order.
            </span>
          ) : null}
        </div>
        {mode === 'order' && order !== undefined ? (
          <FlameChart
            beside={beside}
            dimKind={dimGroup}
            empty="Everything is left out. Tick a kind to see it."
            commandNote={shortMayHold && left.commands.size > 0}
            filters={filters}
            formatAxis={at => axis(at)}
            minSpan={MIN_SPAN_MS}
            range={isWhole(window, analysis.wallMs) ? (partial ? 'Read so far' : 'All of it') : 'Zoomed in'}
            crumbs={orderCrumbs}
            onZoom={next =>
              onWindow(
                next === undefined
                  ? { from: 0, to: analysis.wallMs }
                  : clampWindow({ from: next.view.lo, to: next.view.hi }, analysis.wallMs, MIN_SPAN_MS),
              )
            }
            zoomed={!isWhole(window, analysis.wallMs)}
            onRevealed={onRevealed}
            reveal={reveal}
            scope="the time shown"
            title="What the ferret was doing, in order"
            tree={order}
            view={{ lo: window.from, hi: window.to }}
          />
        ) : added !== undefined && addedView !== undefined ? (
          <FlameChart
            dimKind={dimGroup}
            empty="Everything is left out. Tick a kind to see it."
            commandNote={shortMayHold && left.commands.size > 0}
            filters={filters}
            minSpan={1}
            crumbs={addedCrumbs}
            zoomed={addedZoomView !== undefined}
            range={addedZoomView !== undefined ? 'Zoomed in' : partial ? 'Read so far' : 'All of it'}
            onZoom={setZoom}
            reveal={undefined}
            scope="the whole time"
            title="What the ferret was doing, added up"
            tree={added}
            view={addedView}
          />
        ) : (
          <>
            <div className="fy-fl-bar">{filters}</div>
            <p className="tm-cap" role="status">
              Adding it up…
            </p>
          </>
        )}
        {mode === 'order' && analysis.besideTotal > analysis.beside.length ? (
          <p className="tm-cap">
            Showing {analysis.beside.length} of {analysis.besideTotal} commands left in the background; zoom in for the
            rest.
          </p>
        ) : null}
      </>
    );
  if (cost === undefined) return null;
  return (
    <>
      <TimelineChart
        dimGroup={dimGroup}
        formatAxis={axis}
        formatSpan={usdText}
        lanes={cost.lanes}
        legend={false}
        {...(partial ? { wholeWord: 'Read so far' } : {})}
        length={cost.length}
        onWindow={next => onWindow(clampWindow(next, cost.length, 1))}
        reveal={reveal}
        title="Timeline of what each turn cost"
        window={window}
      />
      {analysis.cut.includes('turns') ? (
        <p className="tm-cap">
          Showing the newest {analysis.turns.length} of {analysis.turnsTotal} turns; the bars start where they begin.
        </p>
      ) : null}
      {cost.unpriced > 0 ? (
        <p className="tm-cap">
          {cost.unpriced} {cost.unpriced === 1 ? 'turn has' : 'turns have'} no price, so{' '}
          {cost.unpriced === 1 ? 'it has' : 'they have'} no bar.
        </p>
      ) : null}
    </>
  );
}

const dayCrossed = (startMs: number, wallMs: number, zone: string): boolean =>
  clockStyle(startMs, startMs + wallMs, wallMs, zone).day;
