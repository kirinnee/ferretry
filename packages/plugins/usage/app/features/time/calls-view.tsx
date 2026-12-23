/**
 * THE CALLS VIEW of Time: which single calls and which tools of ONE ferret were slow or heavy. It shows what worked: a wait for CI,
 * a sleep or another ferret is under "This ferret". A tap on a call zooms that timeline to it. Tokens and dollars are Context's.
 * Every CPU and memory number says "at least".
 */
import { Button, Fold, FoldControls, FoldPage, SegmentedChoice } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import type { CallRow, TimeCalls } from '../../../contract/index.ts';
import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import type { UsageClient } from '../../shell.ts';
import {
  callCells,
  callNotes,
  callsHeadline,
  callTime,
  groupLabel,
  heaviestList,
  heaviestSummary,
  slowestSummary,
  toolCells,
  toolName,
  toolsSummary,
} from './calls-model.ts';
import { treeSummary } from './calls-tree-model.ts';
import { CommandTreeBody } from './command-tree.tsx';
import { clockStyle, clockText } from './format.ts';
import { useCallsAnalysis } from './use-time.ts';

const FIRST = 10;
const BY = [
  { value: 'cpu', label: 'By CPU' },
  { value: 'memory', label: 'By memory' },
] as const;

/** One table cell; its label shows on a phone unless there is nothing to say ("–"). */
const Cell = ({ label, text, title }: { label: string; text: string; title?: string | undefined }) => (
  <td data-empty={text === '–' ? '' : undefined} data-label={label} title={title}>
    {text}
  </td>
);

/** A list that shows its first rows and, on request, every row that was sent: the button never names more than that. */
function Capped<T>({
  rows,
  children,
}: {
  readonly rows: readonly T[];
  readonly children: (shown: readonly T[]) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  return (
    <>
      {children(all ? rows : rows.slice(0, FIRST))}
      {rows.length > FIRST && !all ? (
        <Button className="tm-all" onClick={() => setAll(true)} size="sm" type="button">
          Show all {rows.length}
        </Button>
      ) : null}
    </>
  );
}

function CallTable({
  rows,
  meter,
  clock,
  onShow,
  kind,
}: {
  readonly rows: readonly CallRow[];
  readonly meter: boolean;
  readonly clock: (offset: number) => string;
  readonly onShow: (row: CallRow) => void;
  readonly kind: 'slowest' | 'heaviest';
}) {
  return (
    <Capped rows={rows}>
      {shown => (
        <table className="tm-pt" data-calls-list={kind}>
          <thead>
            <tr>
              {['Call', 'Time', ...(meter ? ['CPU', 'Memory'] : [])].map(head => (
                <th key={head} scope="col">
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(row => {
              const cells = callCells(row);
              return (
                <tr key={`${String(row.offset)}:${String(row.from)}`}>
                  <td>
                    <button className="tm-call" onClick={() => onShow(row)} type="button">
                      {groupLabel(row.group)}
                      <small>
                        {toolName(row.tool)} · {clock(row.from)}
                        {row.failed ? <span className="tm-failed-in"> · failed</span> : null}
                      </small>
                    </button>
                  </td>
                  <td data-label="Time">{callTime(row.ms)}</td>
                  {meter ? (
                    <>
                      <Cell label="CPU" text={cells.cpu} />
                      <Cell label="Memory" text={cells.memory} />
                    </>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Capped>
  );
}

function ToolTable({ calls }: { readonly calls: TimeCalls }) {
  const meter = calls.meter.state === 'on';
  const time = (ms: number | null): string => (ms === null ? '–' : callTime(ms));
  return (
    <Capped rows={calls.tools}>
      {shown => (
        <table className="tm-pt" data-calls-tools="">
          <thead>
            <tr>
              {['Tool', 'Calls', 'Total', 'Typical', 'Slowest', 'Failed', ...(meter ? ['CPU', 'Memory'] : [])].map(
                head => (
                  <th key={head} scope="col">
                    {head}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {shown.map(row => {
              const cells = toolCells(row);
              return (
                <tr key={row.tool}>
                  <td title={row.tool}>{toolName(row.tool)}</td>
                  <td data-label="Calls">{row.calls}</td>
                  <td data-label="Total">{time(row.totalMs)}</td>
                  <td data-label="Typical">{time(row.medianMs)}</td>
                  <td data-label="Slowest">{time(row.slowestMs)}</td>
                  <td data-label="Failed">{row.failed}</td>
                  {meter ? (
                    <>
                      <Cell label="CPU" text={cells.cpu} title={cells.title} />
                      <Cell label="Memory" text={cells.memory} title={cells.title} />
                    </>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Capped>
  );
}

export function CallsView({
  client,
  subject,
  shown,
  pollMs,
  onShow,
  onWaits,
  openContext,
}: {
  readonly client: UsageClient;
  readonly subject: string;
  readonly shown: boolean;
  readonly pollMs?: number;
  /** Zooms the timeline of "This ferret" to a call. */
  readonly onShow: (row: CallRow) => void;
  /** Goes to "This ferret", where the waits are. */
  readonly onWaits: () => void;
  /** Opens Context where this workspace offers it. */
  readonly openContext?: () => void;
}) {
  const { read, reload } = useCallsAnalysis(client, subject, shown, pollMs);
  const { zone } = useInsightsTimeZone();
  const [by, setBy] = useState<'cpu' | 'memory'>('cpu');
  const calls = read.kind === 'ready' ? read.analysis : read.kind === 'loading' ? read.previous : undefined;
  if (read.kind === 'refused')
    return (
      <div className="tm-refused" role="alert">
        <p>{read.why}</p>
        <button className="tm-btn" onClick={reload} type="button">
          Try again
        </button>
      </div>
    );
  if (calls === undefined)
    return (
      <p className="tm-cap" role="status">
        Reading the calls…
      </p>
    );
  if (calls.status === 'unreadable' || calls.startedAt === null || calls.callsTotal === 0)
    return (
      <p className="tm-cap" data-time-state="">
        {calls.status === 'unreadable'
          ? `Calls cannot be read for this ferret: ${calls.note ?? 'its transcript could not be read.'}`
          : calls.waited > 0
            ? 'Only waiting so far.'
            : 'No calls yet. They show up here as the ferret works.'}
      </p>
    );
  const startMs = Date.parse(calls.startedAt);
  const lastMs = Math.max(0, ...calls.slowest.map(row => row.to), ...calls.heaviest.map(row => row.to));
  const day = clockStyle(startMs, startMs + lastMs, 3_600_000, zone).day;
  const clock = (offset: number): string => clockText(startMs + offset, zone, { seconds: false, day });
  const meter = calls.meter.state === 'on';
  return (
    <FoldPage page="usage-time-calls">
      <div data-time-calls="">
        {read.kind === 'ready' && read.since !== undefined ? (
          <p className="tm-mut" data-time-stale="">
            Not updated since {clockText(read.since, zone, { seconds: false, day: false })}
          </p>
        ) : null}
        <p className="tm-say" data-time-say="">
          {callsHeadline(calls)}
        </p>
        <FoldControls className="mt-3" />
        <Fold
          className="mt-4 border-t border-border"
          id="command-tree"
          summary={treeSummary(calls.tree, { meter: calls.meter, live: calls.live })}
          title="Command tree"
        >
          <CommandTreeBody state={{ meter: calls.meter, live: calls.live }} tree={calls.tree} />
        </Fold>
        <Fold
          className="mt-2 border-t border-border"
          id="slowest"
          summary={slowestSummary(calls)}
          title="Slowest calls"
        >
          <p className="tm-cap">Tap a call to see it on the timeline.</p>
          <CallTable clock={clock} kind="slowest" meter={meter} onShow={onShow} rows={calls.slowest} />
        </Fold>
        {meter && calls.heaviest.length > 0 ? (
          <Fold
            className="mt-2 border-t border-border"
            id="heaviest"
            summary={heaviestSummary(calls)}
            title="Heaviest commands"
          >
            <SegmentedChoice label="Order" layout="fit" onChange={setBy} options={BY} size="sm" value={by} />
            <CallTable clock={clock} kind="heaviest" meter onShow={onShow} rows={heaviestList(calls, by)} />
          </Fold>
        ) : null}
        <Fold className="mt-2 border-t border-border" id="tools" summary={toolsSummary(calls)} title="By tool">
          <ToolTable calls={calls} />
          <p className="tm-cap">
            Tokens and dollars per tool are in{' '}
            {openContext === undefined ? (
              "Context's tool table"
            ) : (
              <button className="tm-link" onClick={openContext} type="button">
                Context's tool table
              </button>
            )}
            .
          </p>
        </Fold>
        <div className="tm-notes" data-calls-notes="">
          {callNotes(calls).map(line => (
            <p className="tm-cap" key={line}>
              {line}
            </p>
          ))}
          <p className="tm-cap">
            Waits for CI, sleep or other ferrets are under{' '}
            <button className="tm-link" onClick={onWaits} type="button">
              This ferret
            </button>
            .
          </p>
        </div>
      </div>
    </FoldPage>
  );
}
