import { clampWindow, TimelineChart, type TimelineWindow } from '@ferretry/app/ui';
import { useCallback, useMemo } from 'react';
import type { TimeAnalysis } from '../../../contract/index.ts';
import { usdText } from '../context/format.ts';
import { clockStyle, clockText, formatDuration } from './format.ts';
import { type LeftOut, NOTHING_LEFT_OUT } from './left-out.ts';
import { costTimeline, overviewOf, timeLanes } from './time-model.ts';
import type { TimeUnit } from './time-model.ts';

/** The narrowest stretch a zoom reaches on the time axis. */
const MIN_SPAN_MS = 1_000;

/** Does a finer read cover the window on screen? Then it is the picture to draw; otherwise the whole one is, until it arrives. */
export const covers = (read: TimeAnalysis | undefined, window: TimelineWindow): read is TimeAnalysis =>
  read !== undefined && read.window.from <= window.from + 1 && read.window.to >= window.to - 1;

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
  partial,
  leftOut = NOTHING_LEFT_OUT,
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
  /** Only the first part of the ferret was read: the range says so instead of "All of it". */
  readonly partial: boolean;
  /** Kinds of time that are not counted: their bars are drawn dimmed. */
  readonly leftOut?: LeftOut;
}) {
  const startMs = analysis.startedAt === null ? 0 : Date.parse(analysis.startedAt);
  const clockAt = useCallback(
    (offset: number, seconds: boolean): string =>
      clockText(startMs + offset, zone, { seconds, day: dayCrossed(startMs, analysis.wallMs, zone) }),
    [startMs, analysis.wallMs, zone],
  );
  const time = useMemo(() => timeLanes(picture, clockAt, leftOut), [picture, clockAt, leftOut]);
  const cost = useMemo(() => costTimeline(analysis, clockAt), [analysis, clockAt]);
  const axis = useCallback(
    (offset: number): string => {
      if (unit === 'cost') return usdText(offset);
      const style = clockStyle(startMs, startMs + analysis.wallMs, window.to - window.from, zone);
      return clockText(startMs + offset, zone, style);
    },
    [unit, startMs, analysis.wallMs, window, zone],
  );
  const isTime = unit === 'time';
  // The strip is drawn from the last WHOLE read, never from a finer one, so it stays full while the chart is zoomed.
  const strip = useMemo(() => (isTime ? overviewOf(analysis) : undefined), [isTime, analysis]);
  return (
    <>
      <TimelineChart
        dimGroup={dimGroup}
        formatAxis={axis}
        formatSpan={isTime ? formatDuration : usdText}
        lanes={isTime ? time : cost.lanes}
        legend={isTime}
        {...(partial ? { wholeWord: 'Read so far' } : {})}
        {...(strip === undefined ? {} : { overview: strip })}
        length={isTime ? analysis.wallMs : cost.length}
        {...(isTime ? { minSpan: MIN_SPAN_MS } : {})}
        onWindow={next => onWindow(clampWindow(next, isTime ? analysis.wallMs : cost.length, isTime ? MIN_SPAN_MS : 1))}
        reveal={reveal}
        title={isTime ? 'Timeline of what the ferret was doing' : 'Timeline of what each turn cost'}
        window={window}
      />
      {isTime && analysis.besideTotal > analysis.beside.length ? (
        <p className="tm-cap">
          Showing {analysis.beside.length} of {analysis.besideTotal} commands left in the background; zoom in for the
          rest.
        </p>
      ) : null}
      {!isTime && analysis.cut.includes('turns') ? (
        <p className="tm-cap">
          Showing the newest {analysis.turns.length} of {analysis.turnsTotal} turns; the bars start where they begin.
        </p>
      ) : null}
      {!isTime && cost.unpriced > 0 ? (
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
