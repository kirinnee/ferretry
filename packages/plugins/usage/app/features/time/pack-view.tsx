/**
 * THE PACK VIEW of Time: a lead and everything under it. Duration is one lane per ferret on one clock (a helper under the ferret
 * that started it); Token cost is the same pack on its side, a bar as wide as the ferret and everything under it. Under both, a
 * table that becomes rows on a phone; Cool adds who handed what to whom, from what Ferrets knows and nothing else.
 */
import {
  clampWindow,
  Fold,
  FoldControls,
  FoldPage,
  isWhole,
  SegmentedChoice,
  TimelineChart,
  type TimelineWindow,
  useDataView,
  useFoldDrawn,
} from '@ferretry/app/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TimeKind, TimePack } from '../../../contract/index.ts';
import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import { usdText } from '../context/format.ts';
import type { UsageClient } from '../../shell.ts';
import { FlameChart, type FlameView } from './flame-chart.tsx';
import { FlameFilters } from './flame-filters.tsx';
import {
  buildPackAddedUp,
  commandsPresent,
  crumbsOfZoom,
  effectiveZoom,
  type Filters,
  keepLaneNames,
  kindsWithOther,
  type ZoomTarget,
  zoomView,
} from './flame-model.ts';
import { clockStyle, clockText, formatDuration } from './format.ts';
import { PackCommandTree } from './pack-command-tree.tsx';
import { packInputs, scopeWords } from './sankey-model.ts';
import { SankeySection } from './sankey-section.tsx';
import { packHow } from './time-preferences.ts';
import {
  costHeadline,
  costLanes,
  durationHeadline,
  durationLanes,
  handoffDiagram,
  handoffSummary,
  nameList,
  type PackCost,
  packRows,
  packTableSummary,
  packTimelineSummary,
} from './pack-model.ts';
import type { TimeUnit } from './time-model.ts';
import { useKeptNames } from './use-kept-names.ts';
import { usePackAnalysis } from './use-time.ts';

const MIN_SPAN_MS = 1_000;

/** The pack's folding memory on this device. */
const PACK_FOLD_PAGE = 'usage-time-pack';

const costText = (cost: PackCost, own: boolean): string => {
  if (own) return cost.own === null ? 'not known' : `${cost.ownFloor ? 'at least ' : ''}${usdText(cost.own)}`;
  if (cost.own === null && cost.withHelpers === 0) return 'not known';
  return `${cost.atLeast ? 'at least ' : ''}${usdText(cost.withHelpers)}`;
};

/** On a narrow pane only this many rows show until "Show all" is pressed (a pack of 40 is a page of 20,000 px as rows). */
const ROWS_NARROW = 12;

function PackTable({ pack, open }: { readonly pack: TimePack; readonly open: (ferret: string, name: string) => void }) {
  const [all, setAll] = useState(false);
  const rows = packRows(pack);
  return (
    <>
      <table className="tm-pt" data-all={all ? '' : undefined} data-pack-table="">
        <thead>
          <tr>
            <th scope="col">Ferret</th>
            <th scope="col">Alive</th>
            <th scope="col">Working</th>
            <th scope="col">Waiting</th>
            <th scope="col">Own cost</th>
            <th scope="col">With helpers</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ lane, alive, working, waiting, cost }, index) => (
            <tr data-late={index >= ROWS_NARROW ? '' : undefined} key={lane.ferret}>
              <td style={{ ['--indent' as string]: lane.depth }}>
                <button className="tm-link" onClick={() => open(lane.ferret, lane.name)} type="button">
                  {lane.name}
                </button>
                {lane.title === undefined ? null : <small>{lane.title}</small>}
                {lane.status === 'read' ? null : (
                  <small>{lane.status === 'partial' ? 'read in part' : 'not read'}</small>
                )}
              </td>
              <td data-label="Alive">{lane.from === null ? '–' : formatDuration(alive)}</td>
              <td data-label="Working">{lane.from === null ? '–' : formatDuration(working)}</td>
              <td data-label="Waiting">{lane.from === null ? '–' : formatDuration(waiting)}</td>
              <td data-label="Own cost" title={lane.costWhy}>
                {costText(cost, true)}
              </td>
              <td data-label="With helpers">{costText(cost, false)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > ROWS_NARROW && !all ? (
        <button className="tm-more tm-more-narrow" onClick={() => setAll(true)} type="button">
          Show all {rows.length}
        </button>
      ) : null}
    </>
  );
}

/** The sequence picture: ferrets across the top, one arrow per handoff, blue down (started), green back (finished). */
function Handoffs({ pack, clock }: { readonly pack: TimePack; readonly clock: (offset: number) => string }) {
  const diagram = handoffDiagram(pack, clock);
  const left = [
    diagram.hiddenFerrets > 0 ? `${String(diagram.hiddenFerrets)} more ferrets` : undefined,
    diagram.hiddenArrows > 0 ? `${String(diagram.hiddenArrows)} arrows` : undefined,
  ].filter((part): part is string => part !== undefined);
  return (
    <div className="tm-hand" data-pack-handoffs="" style={{ ['--n' as string]: diagram.ferrets.length }}>
      <div className="tm-hand-head" aria-hidden="true">
        {diagram.ferrets.map(({ name, cut }) => (
          <b key={name} title={name}>
            {cut}
          </b>
        ))}
      </div>
      <ol>
        {diagram.arrows.map((arrow, index) => (
          <li
            aria-label={arrow.said}
            className="tm-hand-row"
            data-kind={arrow.kind}
            key={`${String(index)}:${arrow.said}`}
            style={{
              ['--l' as string]: Math.min(arrow.from, arrow.to),
              ['--w' as string]: Math.abs(arrow.to - arrow.from),
            }}
          >
            <span className="tm-hand-arrow" data-back={arrow.to < arrow.from ? '' : undefined}>
              <span className="tm-hand-label">
                {arrow.word}
                <small>{arrow.time}</small>
              </span>
            </span>
          </li>
        ))}
      </ol>
      <p className="tm-cap">
        Blue: work handed down. Green: a result handed back.
        {left.length === 0 ? '' : ` Not drawn: ${left.join(' and ')}.`}
        {diagram.notDone.length === 0 ? '' : ` ${nameList(diagram.notDone)} did not say they were done.`}
      </p>
    </div>
  );
}

export function PackView({
  client,
  subject,
  shown,
  unit,
  pollMs,
  open,
  left,
  onLeft,
}: {
  readonly client: UsageClient;
  readonly subject: string;
  readonly shown: boolean;
  readonly unit: TimeUnit;
  readonly pollMs?: number;
  readonly open: (ferret: string, name: string) => void;
  /** What the person has ticked off: the same for every picture on the page. */
  readonly left: Filters;
  readonly onLeft: (next: Filters) => void;
}) {
  const how = packHow.use();
  const setHow = packHow.write;
  // What was tapped: a frame (its id) or a group of thin bars (its first and last id), never a range that is found again.
  const [zoom, setZoom] = useState<ZoomTarget | undefined>(undefined);
  const zoomId = zoom?.ids.length === 1 ? zoom.ids[0] : undefined;
  // Each lane's exact sum is the biggest part of the answer: asked for only while the section that draws it is open.
  const lanesDrawn = useFoldDrawn(PACK_FOLD_PAGE, 'lanes');
  const sankeyDrawn = useFoldDrawn(PACK_FOLD_PAGE, 'pack-sankey');
  const { read, reload } = usePackAnalysis(
    client,
    subject,
    shown,
    pollMs,
    unit === 'time' && ((how === 'added' && lanesDrawn) || sankeyDrawn),
  );
  const pack = read.kind === 'ready' ? read.analysis : read.kind === 'loading' ? read.previous : undefined;
  const cool = useDataView() === 'cool';
  const { zone } = useInsightsTimeZone();
  const [windows, setWindows] = useState<Readonly<Record<TimeUnit, TimelineWindow | null>>>({ time: null, cost: null });
  const startMs = pack?.startedAt == null ? 0 : Date.parse(pack.startedAt);
  const wall = pack?.wallMs ?? 0;
  const clock = useCallback(
    (offset: number, seconds = false): string =>
      clockText(startMs + offset, zone, {
        seconds,
        day: clockStyle(startMs, startMs + wall, wall, zone).day,
      }),
    [startMs, wall, zone],
  );
  const time = useMemo(() => (pack === undefined ? [] : durationLanes(pack, clock, open)), [pack, clock, open]);
  const cost = useMemo(() => (pack === undefined ? undefined : costLanes(pack)), [pack]);
  // a name the reader has zoomed to stays on screen when a later read pours it into "other" (the sum does not change)
  const keep = useCallback(
    (next: TimePack['lanes'] | undefined, previous: TimePack['lanes'] | undefined) =>
      next === undefined ? next : keepLaneNames(next, previous, zoomId),
    [zoomId],
  );
  const lanes = useKeptNames(pack?.lanes, keep);
  const added = useMemo(
    () => (lanes === undefined || how !== 'added' ? undefined : buildPackAddedUp(lanes, left)),
    [lanes, how, left],
  );
  // a zoom whose frame has gone is no zoom: all of it is shown, and said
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
  const cells = useMemo(() => lanes?.flatMap(lane => lane.breakdown ?? []) ?? [], [lanes]);
  const kindMs = useMemo(() => {
    const out = new Map<TimeKind, number>();
    for (const row of cells) out.set(row.kind, (out.get(row.kind) ?? 0) + row.ms);
    return out;
  }, [cells]);
  const commandMs = useMemo(() => {
    const out = new Map<string, number>();
    for (const row of cells) if (row.command !== undefined) out.set(row.command, (out.get(row.command) ?? 0) + row.ms);
    return out;
  }, [cells]);
  const floorKinds = useMemo(() => kindsWithOther(cells), [cells]);
  const packFilters = (
    <FlameFilters
      atLeast={
        new Set(cells.flatMap(row => (row.command !== undefined && floorKinds.has(row.kind) ? [row.command] : [])))
      }
      shortMayHold={floorKinds.size > 0}
      commandMs={commandMs}
      commands={commandsPresent(cells)}
      kindMs={kindMs}
      left={left}
      onChange={onLeft}
    />
  );
  const length = unit === 'time' ? wall : (cost?.length ?? 1);
  const set = windows[unit];
  const window: TimelineWindow = set ?? { from: 0, to: length };
  const onWindow = useCallback(
    (next: TimelineWindow): void => {
      const clamped = clampWindow(next, length, unit === 'time' ? MIN_SPAN_MS : 1);
      setWindows(previous => ({ ...previous, [unit]: isWhole(clamped, length) ? null : clamped }));
    },
    [unit, length],
  );

  if (read.kind === 'refused')
    return (
      <div className="tm-refused" role="alert">
        <p>{read.why}</p>
        <button className="tm-btn" onClick={reload} type="button">
          Try again
        </button>
      </div>
    );
  if (pack === undefined)
    return (
      <p className="tm-cap" role="status">
        Reading the transcripts of the pack…
      </p>
    );
  if (pack.lanes.length < 2)
    return (
      <p className="tm-cap" data-time-state="">
        This ferret has no helpers, so there is no pack to draw.
      </p>
    );
  const headline = unit === 'time' ? durationHeadline(pack) : costHeadline(pack);
  const unreadable = pack.lanes.filter(lane => lane.status === 'unreadable');
  return (
    <FoldPage page={PACK_FOLD_PAGE}>
      <div data-time-pack="">
        {read.kind === 'ready' && read.since !== undefined ? (
          <p className="tm-mut" data-time-stale="">
            Not updated since {clockText(read.since, zone, { seconds: false, day: false })}
          </p>
        ) : null}
        {pack.note === undefined ? null : (
          <p className="tm-warn" data-time-state="">
            {pack.note}
          </p>
        )}
        {unreadable.map(lane => (
          <p className="tm-cap" key={lane.ferret}>
            {lane.name} could not be read, so it has no bars and no cost.
          </p>
        ))}
        <p className="tm-say" data-time-say="">
          {headline.say}
        </p>
        <p className="tm-sub">{headline.sub}</p>
        <FoldControls className="mt-3" />
        <Fold
          className="mt-4 border-t border-border"
          id="lanes"
          summary={packTimelineSummary(pack, unit)}
          title="Lead and sub-ferrets"
        >
          {unit === 'time' ? (
            <div className="fy-fl-modes">
              <SegmentedChoice
                label="How to draw the pack"
                layout="fit"
                onChange={setHow}
                options={[
                  { value: 'added', label: 'Added up' },
                  { value: 'lanes', label: 'Lanes' },
                ]}
                size="sm"
                value={how}
              />
              {how === 'added' ? (
                <span className="tm-mut" data-flame-whole="">
                  Added up covers the whole time, not the part you zoomed to. Ferret time adds up, so it is longer than
                  the clock.
                </span>
              ) : null}
            </div>
          ) : null}
          {unit === 'time' && how === 'added' ? (
            added !== undefined && addedView !== undefined ? (
              <FlameChart
                dimKind={null}
                empty="Everything is left out. Tick a kind to see it."
                commandNote={floorKinds.size > 0 && left.commands.size > 0}
                filters={packFilters}
                crumbs={addedCrumbs}
                zoomed={addedZoomView !== undefined}
                minSpan={1}
                onZoom={setZoom}
                range={
                  addedZoomView !== undefined
                    ? 'Zoomed in'
                    : pack?.cut.includes('time') === true
                      ? 'Read so far'
                      : pack?.cut.includes('lanes') === true
                        ? `All of the ${String(pack.lanes.length)} shown`
                        : 'All of it'
                }
                reveal={undefined}
                scope="the whole pack"
                title="What the lead and its helpers did, added up"
                tree={added}
                view={addedView}
              />
            ) : (
              <>
                <div className="fy-fl-bar">{packFilters}</div>
                <p className="tm-cap" role="status">
                  Adding it up…
                </p>
              </>
            )
          ) : (
            <TimelineChart
              formatAxis={offset =>
                unit === 'cost'
                  ? usdText(offset)
                  : clockText(
                      startMs + offset,
                      zone,
                      clockStyle(startMs, startMs + wall, window.to - window.from, zone),
                    )
              }
              formatSpan={unit === 'cost' ? usdText : formatDuration}
              idle="Point at a bar or tap it."
              lanes={unit === 'time' ? time : (cost?.lanes ?? [])}
              legend={unit === 'time'}
              length={length}
              {...(unit === 'time' ? { minSpan: MIN_SPAN_MS } : {})}
              onWindow={onWindow}
              title={unit === 'time' ? 'Timeline of the lead and its helpers' : 'What the lead and its helpers cost'}
              window={window}
              {...(pack.cut.includes('time') ? { wholeWord: 'Read so far' } : {})}
              {...(unit === 'cost' ? { overview: false as const } : {})}
            />
          )}
        </Fold>
        {unit === 'time' ? (
          <>
            <SankeySection
              id="pack-sankey"
              inputs={pack.lanes.every(lane => lane.breakdown !== undefined) ? packInputs(pack.lanes) : undefined}
              left={left}
              onLeft={onLeft}
              scope={scopeWords(pack.cut.includes('time'), pack.lanes.length, pack.lanesTotal)}
              summary={`${String(pack.lanes.length)} ferrets, side by side`}
              title="Where the pack's time flows"
            />
            <PackCommandTree
              client={client}
              ferrets={pack.lanes.length}
              id="pack-command-tree"
              pollMs={pollMs}
              shown={shown}
              subject={subject}
            />
          </>
        ) : null}
        {cool && unit === 'time' ? (
          <Fold
            className="mt-2 border-t border-border"
            id="handoffs"
            summary={handoffSummary(pack)}
            title="Who handed what to whom"
          >
            <Handoffs clock={offset => clock(offset)} pack={pack} />
          </Fold>
        ) : null}
        <Fold className="mt-2 border-t border-border" id="table" summary={packTableSummary(pack)} title="As a table">
          <PackTable open={open} pack={pack} />
        </Fold>
      </div>
    </FoldPage>
  );
}
