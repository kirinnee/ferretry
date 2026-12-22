/**
 * THE TIME VIEW (`ferret.side:time`): where ONE ferret's time and token cost went. It opens as an instance tab from "+" or the
 * ferret menu, like Context. One scrollable page of sections under hairlines (no boxes), written for 390 px first and
 * widening by the pane's own width. Top to bottom: how numbers are shown, Duration or Token cost, one sentence and one line
 * under it, where it went, the timeline, and the longest waits or the dearest turns.
 *
 * Every state has a sentence: reading, partial, unreadable, no events yet, refused. Nothing is drawn for a number that is not known.
 */
import {
  DataViewSwitch,
  FoldPage,
  isWhole,
  SegmentedChoice,
  type TimelineWindow,
  useFoldDrawn,
  windowOnBar,
} from '@ferretry/app/ui';
import { useFerretWorkspace } from '@ferretry/app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CallRow, TimeAnalysis, TimeSpan, TimeTurn } from '../../../contract/index.ts';
import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import type { UsageClient } from '../../shell.ts';
import { useContextPanelVisible } from '../context/use-context.ts';
import { usdText } from '../context/format.ts';
import { clockStyle, clockText, formatDuration } from './format.ts';
import { CallsView } from './calls-view.tsx';
import { PackView } from './pack-view.tsx';
import { Section } from './time-section.tsx';
import { DearestTurns, LongestWaits } from './time-lists.tsx';
import {
  costAxisLength,
  costHeadline,
  costRows,
  dearestTurns,
  backgroundFailures,
  durationHeadline,
  spanKey,
  timeRows,
  type TimeUnit,
} from './time-model.ts';
import { covers, TimeTimeline } from './time-timeline.tsx';
import { notCountedLine } from './left-out.ts';
import { allWaitsLeftOutLine, waitsLeftOutLine } from './waits-left-out.ts';
import { SankeySection, TIME_FOLD_PAGE } from './sankey-section.tsx';
import { timeHow } from './time-preferences.ts';
import { type FlameMode, type Filters, startFilters } from './flame-model.ts';
import { useTimeAnalysis, useWindowRead } from './use-time.ts';
import { WhereItWent } from './where-it-went.tsx';

const UNITS = [
  { value: 'time', label: 'Duration' },
  { value: 'cost', label: 'Token cost' },
] as const;

const SCOPES = [
  { value: 'self', label: 'This ferret' },
  { value: 'pack', label: 'Pack' },
  { value: 'calls', label: 'Calls' },
] as const;

type Scope = (typeof SCOPES)[number]['value'];

/** The sentence a state that has no picture says. */
function stateSentence(analysis: TimeAnalysis): string | undefined {
  if (analysis.status === 'unreadable')
    return `Time cannot be read for this ferret: ${analysis.note ?? 'its transcript could not be read.'}`;
  if (analysis.startedAt === null || analysis.wallMs <= 0)
    return 'No events yet: nothing has been recorded for this ferret, so there is no timeline to draw.';
  return undefined;
}

export function TimePanel({
  client,
  subject,
  pollMs,
}: {
  readonly client: UsageClient;
  readonly subject: string | undefined;
  /** How often a ferret is read again; a suite shortens it. */
  readonly pollMs?: number;
}) {
  const [scope, setScope] = useState<Scope>('self');
  // How the time is drawn and what is ticked off; the same for the flame chart and the Sankey.
  const mode: FlameMode = timeHow.use();
  const setMode = timeHow.write;
  const [left, setLeft] = useState<Filters>(startFilters);
  // The Sankey is a section that starts closed: the exact sum is asked for only while it is open.
  const sankeyDrawn = useFoldDrawn(TIME_FOLD_PAGE, 'sankey');
  // A ferret of the pack whose own Time was opened from a lane's name; the pack stays the subject's.
  const [focus, setFocus] = useState<{ readonly ferret: string; readonly name: string } | undefined>(undefined);
  const [helpers, setHelpers] = useState(0);
  const ferret = focus?.ferret ?? subject ?? '';
  const { ref, shown } = useContextPanelVisible(subject ?? '');
  const { read, reload } = useTimeAnalysis(
    client,
    ferret,
    shown && scope === 'self',
    pollMs,
    // The exact sum is the biggest part of an answer: asked for only while the page draws it.
    mode === 'added' || sankeyDrawn,
  );
  const analysis = read.kind === 'ready' ? read.analysis : read.kind === 'loading' ? read.previous : undefined;
  const { zone } = useInsightsTimeZone();
  const [unit, setUnit] = useState<TimeUnit>('time');
  // The window a person set stays put while a live ferret is read again; `null` is "all of it", which follows a growing ferret.
  const [windows, setWindows] = useState<Readonly<Record<TimeUnit, TimelineWindow | null>>>({ time: null, cost: null });
  const [chosen, setChosen] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ key: string; n: number } | undefined>(undefined);
  const chart = useRef<HTMLDivElement | null>(null);

  // Whether the Pack choice is offered: the subject has helpers (a number its own Time answer carries).
  const subjectHelpers = analysis !== undefined && analysis.ferret === subject ? analysis.helpers : undefined;
  useEffect(() => {
    if (subjectHelpers !== undefined) setHelpers(subjectHelpers);
  }, [subjectHelpers]);
  const choosePack = (next: Scope): void => {
    setFocus(undefined);
    setScope(next);
  };
  const openFerret = useCallback(
    (id: string, name: string): void => {
      setFocus(id === subject ? undefined : { ferret: id, name });
      setScope('self');
      setWindows({ time: null, cost: null });
      setChosen(null);
    },
    [subject],
  );

  const startMs = analysis?.startedAt == null ? 0 : Date.parse(analysis.startedAt);
  const wall = analysis?.wallMs ?? 0;
  const costLength = useMemo(() => (analysis === undefined ? 0 : costAxisLength(analysis)), [analysis]);
  const length = unit === 'time' ? wall : costLength;
  const set = windows[unit];
  const window: TimelineWindow = set ?? { from: 0, to: length };
  const finer = useWindowRead(
    client,
    ferret,
    unit === 'time' && set !== null ? set : undefined,
    analysis?.computedAt,
    shown,
  );
  const picture = covers(finer, window) ? finer : analysis;

  const onWindow = useCallback(
    (next: TimelineWindow): void => {
      setWindows(previous => ({ ...previous, [unit]: isWhole(next, length) ? null : next }));
    },
    [unit, length],
  );
  // Another unit has other rows: what was tapped in the first means nothing in the second.
  const changeUnit = (next: TimeUnit): void => {
    setUnit(next);
    setChosen(null);
  };

  const clockAt = (offset: number): string =>
    clockText(startMs + offset, zone, clockStyle(startMs, startMs + wall, 60 * 60_000, zone));
  const show = (key: string, from: number, to: number, minimum: number): void => {
    onWindow(windowOnBar({ from, to }, length, minimum));
    setReveal(previous => ({ key, n: (previous?.n ?? 0) + 1 }));
    chart.current?.scrollIntoView?.({ block: 'center' });
  };
  const showSpan = (span: TimeSpan): void => show(spanKey(span), span.from, span.to, 1_000);
  // A call tapped in Calls: back to "This ferret", in Duration. It is zoomed to once THAT ferret's own Time has been read afresh
  // (the one on screen before was another view's, another ferret's or an older length).
  const [tapped, setTapped] = useState<{ ferret: string; row: CallRow; seen: string | undefined } | undefined>(
    undefined,
  );
  const showCall = (row: CallRow): void => {
    setFocus(undefined);
    setScope('self');
    setUnit('time');
    setChosen(null);
    setTapped({ ferret: subject ?? '', row, seen: analysis?.ferret === subject ? analysis?.computedAt : undefined });
  };
  useEffect(() => {
    if (tapped === undefined || read.kind !== 'ready') return;
    const fresh = read.analysis;
    if (fresh.ferret !== tapped.ferret || fresh.computedAt === tapped.seen) return;
    const next = windowOnBar({ from: tapped.row.from, to: tapped.row.to }, fresh.wallMs, 1_000);
    setWindows(previous => ({ ...previous, time: isWhole(next, fresh.wallMs) ? null : next }));
    setReveal(previous => ({ key: `call:${String(tapped.row.offset)}`, n: (previous?.n ?? 0) + 1 }));
    setTapped(undefined);
    chart.current?.scrollIntoView?.({ block: 'center' });
  }, [tapped, read]);
  const workspace = useFerretWorkspace();
  const openContext = workspace?.shows('context') === true ? () => workspace.showPanel('context') : undefined;
  const showTurn = (turn: TimeTurn): void => {
    const dearest = analysis?.turns.filter(t => (t.usdMicros ?? 0) > 0) ?? [];
    const before = dearest.slice(0, dearest.indexOf(turn)).reduce((sum, t) => sum + (t.usdMicros ?? 0), 0);
    const start = costLength - dearest.reduce((sum, t) => sum + (t.usdMicros ?? 0), 0);
    show(`t:${String(turn.n)}`, start + before, start + before + (turn.usdMicros ?? 0), 1);
  };

  if (subject === undefined) return <p className="tm-cap">Open a ferret to see where its time went.</p>;
  const sentence = analysis === undefined ? undefined : stateSentence(analysis);
  const headline =
    analysis === undefined
      ? undefined
      : unit === 'time'
        ? durationHeadline(analysis, left.kinds)
        : costHeadline(analysis);
  const rows = analysis === undefined ? [] : unit === 'time' ? timeRows(analysis, left.kinds) : costRows(analysis);
  const allWaitsLeftOut =
    analysis === undefined || unit !== 'time' ? undefined : allWaitsLeftOutLine(analysis.longestWaits, left.kinds);
  const leftOutWaits =
    analysis === undefined || unit !== 'time' ? undefined : waitsLeftOutLine(analysis.longestWaits, left.kinds);
  const notCounted = analysis === undefined || unit !== 'time' ? undefined : notCountedLine(analysis, left.kinds);
  const busy = read.kind === 'loading';

  return (
    <FoldPage page={TIME_FOLD_PAGE}>
      <div className="tm" data-time-panel="" ref={ref}>
        {subject !== undefined ? (
          <div className="tm-vt">
            <SegmentedChoice
              label="Scope"
              layout="fit"
              onChange={choosePack}
              options={helpers > 0 ? SCOPES : SCOPES.filter(option => option.value !== 'pack')}
              size="sm"
              value={scope}
            />
            {focus === undefined ? null : (
              <span className="tm-mut" data-time-focus="">
                Time of {focus.name}.{' '}
                <button className="tm-link" onClick={() => choosePack('pack')} type="button">
                  Back to the pack
                </button>
              </span>
            )}
          </div>
        ) : null}
        {scope === 'calls' ? null : (
          <div className="tm-vt">
            {/* Token cost of a pack is one picture: Cool changes nothing there, so the choice is not offered. */}
            {scope === 'pack' && unit === 'cost' ? null : (
              <span className="tm-view">
                <DataViewSwitch />
              </span>
            )}
            <SegmentedChoice
              label="What to show"
              layout="fit"
              onChange={changeUnit}
              options={UNITS}
              size="sm"
              value={unit}
            />
            {scope === 'self' && busy && analysis !== undefined ? <span className="tm-mut">reading…</span> : null}
            {scope === 'self' && read.kind === 'ready' && read.since !== undefined ? (
              <span className="tm-mut" data-time-stale="">
                Not updated since {clockText(read.since, zone, { seconds: false, day: false })}
              </span>
            ) : null}
          </div>
        )}
        {scope === 'calls' && subject !== undefined ? (
          <CallsView
            client={client}
            onShow={showCall}
            onWaits={() => choosePack('self')}
            shown={shown}
            subject={subject}
            {...(openContext === undefined ? {} : { openContext })}
            {...(pollMs === undefined ? {} : { pollMs })}
          />
        ) : scope === 'pack' && subject !== undefined ? (
          <PackView
            client={client}
            open={openFerret}
            shown={shown}
            subject={subject}
            left={left}
            onLeft={setLeft}
            unit={unit}
            {...(pollMs === undefined ? {} : { pollMs })}
          />
        ) : read.kind === 'refused' ? (
          <div className="tm-refused" role="alert">
            <p>{read.why}</p>
            <button className="tm-btn" onClick={reload} type="button">
              Try again
            </button>
          </div>
        ) : analysis === undefined || headline === undefined ? (
          <p className="tm-cap" role="status">
            Reading the transcript…
          </p>
        ) : sentence !== undefined ? (
          <p className="tm-cap" data-time-state="">
            {sentence}
          </p>
        ) : (
          <>
            {/* Only a timeline whose end was not read says so here; a cut price speaks at the cost, a cut turn list at the list. */}
            {analysis.cut.includes('time') ? (
              <p className="tm-warn" data-time-state="">
                Only the first {formatDuration(analysis.wallMs)} were read. The rest is not counted yet.
                {analysis.note === undefined ? null : <span className="tm-block">{analysis.note}</span>}
              </p>
            ) : null}
            <p className="tm-say" data-time-say="">
              {headline.say}
            </p>
            {headline.sub === '' ? null : <p className="tm-sub">{headline.sub}</p>}
            {unit === 'cost' && analysis.cut.includes('cost') && analysis.cost.usdMicros > 0 ? (
              <p className="tm-warn" data-time-state="">
                {analysis.cost.why ?? 'This price covers only part of the ferret, so the real cost is higher.'}
              </p>
            ) : null}
            {notCounted === undefined ? null : (
              <p className="tm-cap" data-time-not-counted="">
                {notCounted}
              </p>
            )}
            <Section title="Where it went">
              <WhereItWent
                elsewhere={backgroundFailures(analysis, rows, left.kinds)}
                chosen={chosen}
                onChoose={setChosen}
                rows={rows}
                spell={unit === 'time' ? formatDuration : usdText}
                total={unit === 'time' ? wall : analysis.cost.usdMicros}
              />
            </Section>
            <Section title="Timeline">
              <div ref={chart}>
                <TimeTimeline
                  analysis={analysis}
                  dimGroup={chosen}
                  onWindow={onWindow}
                  left={left}
                  mode={mode}
                  onLeft={setLeft}
                  onMode={setMode}
                  partial={analysis.cut.includes('time')}
                  picture={picture ?? analysis}
                  reveal={reveal}
                  unit={unit}
                  window={window}
                  zone={zone}
                />
              </div>
            </Section>
            {unit === 'time' ? (
              <SankeySection
                id="sankey"
                inputs={
                  analysis.breakdown === undefined
                    ? undefined
                    : [{ ferret: undefined, name: 'This ferret', rows: analysis.breakdown }]
                }
                left={left}
                scope="Covers the whole time, not the part you zoomed to."
                summary={rows
                  .slice(0, 2)
                  .map(row => `${row.word} ${String(row.share)}%`)
                  .join(', ')}
                title="Where the time flows"
              />
            ) : null}
            <Section title={unit === 'time' ? 'Longest waits' : 'Dearest turns'}>
              {unit === 'time' ? (
                <>
                  {allWaitsLeftOut === undefined ? (
                    <LongestWaits
                      clock={offset => clockAt(offset)}
                      onShow={showSpan}
                      spans={analysis.longestWaits.filter(span => !left.kinds.has(span.kind))}
                    />
                  ) : (
                    <p className="tm-cap" data-time-waits-all-left-out="">
                      {allWaitsLeftOut}
                    </p>
                  )}
                  {leftOutWaits === undefined || allWaitsLeftOut !== undefined ? null : (
                    <p className="tm-cap" data-time-waits-left-out="">
                      {leftOutWaits}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <DearestTurns
                    clock={offset => clockAt(offset)}
                    onShow={showTurn}
                    turns={dearestTurns(analysis, 10)}
                  />
                  {analysis.cut.includes('turns') ? (
                    <p className="tm-cap">From the newest {analysis.turns.length} turns.</p>
                  ) : null}
                </>
              )}
            </Section>
          </>
        )}
      </div>
    </FoldPage>
  );
}
