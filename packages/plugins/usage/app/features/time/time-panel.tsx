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
  Fold,
  FoldControls,
  FoldPage,
  isWhole,
  Loading,
  revealFold,
  SegmentedChoice,
  type TimelineWindow,
  useFoldDrawn,
  windowOnBar,
} from '@ferretry/app/ui';
import { useFerretWorkspace } from '@ferretry/app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CallRow, TimeAnalysis, TimeKind, TimeSpan, TimeTurn } from '../../../contract/index.ts';
import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import type { UsageClient } from '../../shell.ts';
import { useContextPanelVisible } from '../context/use-context.ts';
import { usdText } from '../context/format.ts';
import { clockStyle, clockText, formatDuration, keepTogether } from './format.ts';
import { CallsView } from './calls-view.tsx';
import { type Filters, type FlameMode, isLeftOut, startFilters, withKind } from './flame-model.ts';
import { PackView } from './pack-view.tsx';
import { countedMs, NOTHING_LEFT_OUT, notCountedLine } from './left-out.ts';
import { scopeWords } from './sankey-model.ts';
import { SankeySection } from './sankey-section.tsx';
import { timeHow } from './time-preferences.ts';
import { allWaitsLeftOutLine, waitsLeftOutLine } from './waits-left-out.ts';
import { DearestTurns, LongestWaits } from './time-lists.tsx';
import {
  costAxisLength,
  costHeadline,
  costRows,
  dearestTurns,
  backgroundFailures,
  durationHeadline,
  leftOutRows,
  spanKey,
  timeRows,
  timelineSummary,
  type TimeUnit,
  turnsSummary,
  waitsSummary,
  whereSummary,
} from './time-model.ts';
import { covers, TimeTimeline } from './time-timeline.tsx';
import { useTimeAnalysis, useWindowRead } from './use-time.ts';
import { WhereItWent } from './where-it-went.tsx';

/** The page's folding memory: one per view of Time, on this device (never per ferret). */
const TIME_FOLD_PAGE = 'usage-time';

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
  // A ferret of the pack whose own Time was opened from a lane's name; the pack stays the subject's.
  const [focus, setFocus] = useState<{ readonly ferret: string; readonly name: string } | undefined>(undefined);
  const [helpers, setHelpers] = useState(0);
  const ferret = focus?.ferret ?? subject ?? '';
  const { ref, shown } = useContextPanelVisible(subject ?? '');
  // How the time is drawn (Added up first, remembered on this device) and the filters, one set for every picture on the page.
  // A jump shows its bar In order for this visit only; what the reader chose stays what is remembered.
  const remembered = timeHow.use();
  const [visit, setVisit] = useState<FlameMode | undefined>(undefined);
  const mode = visit ?? remembered;
  const setMode = (next: FlameMode): void => {
    setVisit(undefined);
    timeHow.write(next);
  };
  const [left, setFilters] = useState<Filters>(startFilters);
  const [jumpNote, setJumpNote] = useState<{ readonly text: string; readonly where: 'waits' | 'chart' } | undefined>(
    undefined,
  );
  const LEFT_OUT = 'This one is left out by the filter.';
  // the note is about the filter as it was: a change of the filter takes it away
  const setLeft = useCallback((next: Filters): void => {
    setFilters(next);
    setJumpNote(undefined);
  }, []);
  // The last jump the chart has acted on: a jump is made once, and a chart drawn again later (Token cost and back, a closed section
  // opened) never pulls the focus to it again.
  const [lit, setLit] = useState(0);
  // A closed Timeline or Sankey is not drawn and reads nothing: its finer read, and the exact sum, wait until it is open.
  const timelineDrawn = useFoldDrawn(TIME_FOLD_PAGE, 'timeline');
  const whereDrawn = useFoldDrawn(TIME_FOLD_PAGE, 'where');
  const sankeyDrawn = useFoldDrawn(TIME_FOLD_PAGE, 'sankey');
  const [unit, setUnit] = useState<TimeUnit>('time');
  const { read, reload } = useTimeAnalysis(
    client,
    ferret,
    shown && scope === 'self',
    pollMs,
    (mode === 'added' && timelineDrawn) || (unit === 'time' && sankeyDrawn),
  );
  const analysis = read.kind === 'ready' ? read.analysis : read.kind === 'loading' ? read.previous : undefined;
  const { zone } = useInsightsTimeZone();
  // The window a person set stays put while a live ferret is read again; `null` is "all of it", which follows a growing ferret.
  const [windows, setWindows] = useState<Readonly<Record<TimeUnit, TimelineWindow | null>>>({ time: null, cost: null });
  const [chosen, setChosen] = useState<string | null>(null);
  const say = useRef<HTMLParagraphElement>(null);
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
    shown && timelineDrawn,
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
    revealFold(TIME_FOLD_PAGE, 'timeline');
    // the bar a jump means is found in In order (Added up has no stretch of its own): the jump switches to it
    if (unit === 'time') setVisit('order');
    setJumpNote(undefined);
    onWindow(windowOnBar({ from, to }, length, minimum));
    setReveal(previous => ({ key, n: (previous?.n ?? 0) + 1 }));
  };
  // The chart is scrolled to once it is on the page: a section that was closed draws it a moment after the jump opened it.
  useEffect(() => {
    if (reveal !== undefined) chart.current?.scrollIntoView?.({ block: 'center' });
  }, [reveal]);
  const showSpan = (span: TimeSpan): void => {
    if (isLeftOut(left, span)) {
      setJumpNote({ text: LEFT_OUT, where: 'waits' });
      return;
    }
    show(spanKey(span), span.from, span.to, 1_000);
  };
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
    revealFold(TIME_FOLD_PAGE, 'timeline');
    setTapped({ ferret: subject ?? '', row, seen: analysis?.ferret === subject ? analysis?.computedAt : undefined });
  };
  useEffect(() => {
    if (tapped === undefined || read.kind !== 'ready') return;
    const fresh = read.analysis;
    if (fresh.ferret !== tapped.ferret || fresh.computedAt === tapped.seen) return;
    // a call whose command is ticked off has no bar to land on: say so over the chart and go nowhere
    const callSpan = fresh.main.find(span => span.offset === tapped.row.offset);
    if (callSpan !== undefined && isLeftOut(left, callSpan)) {
      setJumpNote({ text: LEFT_OUT, where: 'chart' });
      setTapped(undefined);
      return;
    }
    const next = windowOnBar({ from: tapped.row.from, to: tapped.row.to }, fresh.wallMs, 1_000);
    setWindows(previous => ({ ...previous, time: isWhole(next, fresh.wallMs) ? null : next }));
    revealFold(TIME_FOLD_PAGE, 'timeline');
    setVisit('order');
    setJumpNote(undefined);
    setReveal(previous => ({ key: `call:${String(tapped.row.offset)}`, n: (previous?.n ?? 0) + 1 }));
    setTapped(undefined);
  }, [tapped, read, left]);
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
  const leftOutNow = unit === 'time' ? left.kinds : NOTHING_LEFT_OUT;
  const allWaitsLeftOut =
    analysis === undefined || unit !== 'time' ? undefined : allWaitsLeftOutLine(analysis.longestWaits, left.kinds);
  const leftOutWaits =
    analysis === undefined || unit !== 'time' ? undefined : waitsLeftOutLine(analysis.longestWaits, left.kinds);
  const headline =
    analysis === undefined
      ? undefined
      : unit === 'time'
        ? durationHeadline(analysis, leftOutNow)
        : costHeadline(analysis);
  const rows = analysis === undefined ? [] : unit === 'time' ? timeRows(analysis, leftOutNow) : costRows(analysis);
  const notCounted = analysis === undefined || unit !== 'time' ? undefined : notCountedLine(analysis, leftOutNow);
  const busy = read.kind === 'loading';
  // A chosen row dims the other bars only while its row can be seen and undone: its section is drawn and its kind is counted.
  const dimGroup = whereDrawn && chosen !== null && !leftOutNow.has(chosen as TimeKind) ? chosen : null;
  // A build that failed is time, not cost: the "in the background, not in the totals" words belong to the time view only.
  const elsewhere = analysis === undefined || unit !== 'time' ? [] : backgroundFailures(analysis, rows, leftOutNow);
  // A command that failed is a problem the closed line says in words, not by colour alone.
  const failed = rows.reduce((sum, row) => sum + row.failed, 0) + elsewhere.reduce((sum, each) => sum + each.failed, 0);

  return (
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
        // A panel nobody is looking at has not begun to read, so it is not waiting: a loader there would be a wait that never ends.
        shown ? (
          <Loading kind="panel" label="Reading the time…" />
        ) : (
          <p className="tm-cap" role="status">
            Reading the time…
          </p>
        )
      ) : sentence !== undefined ? (
        <p className="tm-cap" data-time-state="">
          {sentence}
        </p>
      ) : (
        <FoldPage page={TIME_FOLD_PAGE}>
          {/* Only a timeline whose end was not read says so here; a cut price speaks at the cost, a cut turn list at the list. */}
          {analysis.cut.includes('time') ? (
            <p className="tm-warn" data-time-state="">
              Only the first {formatDuration(analysis.wallMs)} were read. The rest is not counted yet.
              {analysis.note === undefined ? null : <span className="tm-block">{analysis.note}</span>}
            </p>
          ) : null}
          <p className="tm-say" data-time-say="" ref={say} tabIndex={-1}>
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
              {keepTogether(notCounted)}{' '}
              <button
                className="tm-link"
                onClick={() => {
                  setLeft({ ...left, kinds: NOTHING_LEFT_OUT });
                  // The line and its button go away: the keyboard stays on the sentence over the page, not on the document.
                  say.current?.focus();
                }}
                type="button"
              >
                Count them
              </button>
            </p>
          )}
          <FoldControls className="mt-3" />
          <Fold
            className="mt-4 border-t border-border"
            id="where"
            summary={`${whereSummary(rows, notCounted !== undefined)}${failed > 0 ? `, ${String(failed)} failed` : ''}`}
            title="Where it went"
          >
            <WhereItWent
              elsewhere={elsewhere}
              chosen={chosen}
              onChoose={setChosen}
              rows={rows}
              spell={unit === 'time' ? formatDuration : usdText}
              {...(unit === 'time'
                ? {
                    ticks: {
                      left: leftOutRows(analysis, left.kinds),
                      onKind: (key: string, counted: boolean) => {
                        // A kind left out has no row to undo a choice on it: the choice goes with it.
                        if (!counted && chosen === key) setChosen(null);
                        setLeft(withKind(left, key as TimeKind, counted));
                      },
                    },
                  }
                : {})}
              total={unit === 'time' ? countedMs(analysis, leftOutNow) : analysis.cost.usdMicros}
            />
          </Fold>
          <Fold
            className="mt-2 border-t border-border"
            id="timeline"
            summary={timelineSummary(analysis, unit, leftOutNow)}
            title="Timeline"
          >
            <div ref={chart}>
              {jumpNote?.where !== 'chart' ? null : (
                <p className="tm-cap" data-time-jump-left-out="" role="status">
                  {jumpNote.text}
                </p>
              )}
              <TimeTimeline
                analysis={analysis}
                dimGroup={dimGroup}
                left={left}
                mode={mode}
                onLeft={setLeft}
                onMode={setMode}
                onWindow={onWindow}
                partial={analysis.cut.includes('time')}
                picture={picture ?? analysis}
                onRevealed={setLit}
                reveal={reveal !== undefined && reveal.n > lit ? reveal : undefined}
                unit={unit}
                window={window}
                zone={zone}
              />
            </div>
          </Fold>
          {unit === 'time' ? (
            <SankeySection
              id="sankey"
              inputs={
                analysis.breakdown === undefined
                  ? undefined
                  : [{ ferret: undefined, name: 'This ferret', rows: analysis.breakdown }]
              }
              left={left}
              onLeft={setLeft}
              scope={scopeWords(analysis.cut.includes('time'))}
              summary={rows
                .slice(0, 2)
                .map(row => `${row.word} ${String(row.share)}%`)
                .join(', ')}
              title="Where the time flows"
            />
          ) : null}
          {unit === 'time' ? (
            <Fold
              className="mt-2 border-t border-border"
              id="waits"
              summary={waitsSummary(analysis, leftOutNow)}
              title="Longest waits"
            >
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
              {jumpNote?.where !== 'waits' ? null : (
                <p className="tm-cap" data-time-jump-left-out="" role="status">
                  {jumpNote.text}
                </p>
              )}
            </Fold>
          ) : (
            <Fold
              className="mt-2 border-t border-border"
              id="turns"
              summary={turnsSummary(analysis)}
              title="Dearest turns"
            >
              <DearestTurns clock={offset => clockAt(offset)} onShow={showTurn} turns={dearestTurns(analysis, 10)} />
              {analysis.cut.includes('turns') ? (
                <p className="tm-cap">From the newest {analysis.turns.length} turns.</p>
              ) : null}
            </Fold>
          )}
        </FoldPage>
      )}
    </div>
  );
}
