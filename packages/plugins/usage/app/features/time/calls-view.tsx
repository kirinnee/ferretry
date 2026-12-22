/**
 * THE CALLS VIEW of Time: which single calls and which tools of ONE ferret were slow or heavy. A headline, the slowest calls and
 * the heaviest commands (10 rows, then "Show all"), and a table by tool that becomes rows on a phone. Tapping a call zooms the
 * timeline of "This ferret" to it. Tokens and dollars are Context's: one line points there.
 *
 * Every CPU and memory number says "at least"; a call without one is blank. A daemon with no meter shows neither column and says why.
 */
import { useState } from 'react';
import type { CallRow, TimeCalls } from '../../../contract/index.ts';
import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import type { UsageClient } from '../../shell.ts';
import {
  BLANK_LINE,
  callsHeadline,
  groupLabel,
  readingText,
  slowestList,
  someBlank,
  toolName,
  toolReading,
} from './calls-model.ts';
import { clockStyle, clockText, formatDuration } from './format.ts';
import { Section } from './time-section.tsx';
import { useCallsAnalysis } from './use-time.ts';

const FIRST = 10;

const name = (tool: string): { readonly name: string; readonly server: string | null } => toolName(tool);

function CallList({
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
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <>
      {meter ? (
        <div aria-hidden="true" className="tm-call-head">
          <span>Call</span>
          <span>Time</span>
          <span>CPU</span>
          <span>Memory</span>
        </div>
      ) : null}
      <ol className="tm-list tm-calls" data-calls-list={kind} data-meter={meter ? 'on' : 'off'}>
        {shown.map(row => {
          const reading = readingText(row);
          const { name: tool, server } = name(row.tool);
          return (
            <li key={`${String(row.offset)}:${String(row.from)}`}>
              <button className="tm-call" onClick={() => onShow(row)} type="button">
                <span className="tm-item-text">
                  {groupLabel(row.group)}
                  <small>
                    {tool}
                    {server === null ? '' : ` · ${server}`} · {clock(row.from)}
                    {row.failed ? <span className="tm-failed-in"> · failed</span> : null}
                  </small>
                </span>
                <span className="tm-n">{formatDuration(row.ms)}</span>
                {meter ? (
                  <>
                    <span title={reading.why ?? undefined} className="tm-n" data-label="CPU">
                      {reading.cpu}
                    </span>
                    <span title={reading.why ?? undefined} className="tm-n" data-label="Memory">
                      {reading.memory}
                    </span>
                  </>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
      {rows.length > FIRST && !all ? (
        <button className="tm-more" onClick={() => setAll(true)} type="button">
          Show all {rows.length}
        </button>
      ) : null}
    </>
  );
}

function ToolTable({ calls }: { readonly calls: TimeCalls }) {
  const [all, setAll] = useState(false);
  const meter = calls.meter.state === 'on';
  const rows = all ? calls.tools : calls.tools.slice(0, FIRST);
  return (
    <>
      <table className="tm-pt" data-calls-tools="">
        <thead>
          <tr>
            <th scope="col">Tool</th>
            <th scope="col">Calls</th>
            <th scope="col">Typical</th>
            <th scope="col">Slowest</th>
            <th scope="col">Failed</th>
            {meter ? <th scope="col">CPU</th> : null}
            {meter ? <th scope="col">Memory</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const { name: tool, server } = name(row.tool);
            const reading = toolReading(row);
            return (
              <tr key={row.tool}>
                <td title={row.tool}>
                  {tool}
                  {server === null ? null : <small>{server}</small>}
                </td>
                <td data-label="Calls">{row.calls}</td>
                <td data-label="Typical">{row.medianMs === null ? '' : formatDuration(row.medianMs)}</td>
                <td data-label="Slowest">{row.slowestMs === null ? '' : formatDuration(row.slowestMs)}</td>
                <td data-label="Failed">{row.failed}</td>
                {meter ? (
                  <td data-label="CPU" title={reading.title}>
                    {reading.cpu}
                  </td>
                ) : null}
                {meter ? (
                  <td data-label="Memory" title={reading.title}>
                    {reading.memory}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      {calls.tools.length > FIRST && !all ? (
        <button className="tm-more" onClick={() => setAll(true)} type="button">
          Show all {calls.toolsTotal}
        </button>
      ) : null}
    </>
  );
}

export function CallsView({
  client,
  subject,
  shown,
  pollMs,
  onShow,
  openContext,
}: {
  readonly client: UsageClient;
  readonly subject: string;
  readonly shown: boolean;
  readonly pollMs?: number;
  /** Zooms the timeline of "This ferret" to a call. */
  readonly onShow: (row: CallRow) => void;
  /** Opens Context where this workspace offers it. */
  readonly openContext?: () => void;
}) {
  const { read, reload } = useCallsAnalysis(client, subject, shown, pollMs);
  const { zone } = useInsightsTimeZone();
  const [withoutWaiting, setWithoutWaiting] = useState(true);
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
  if (calls.status === 'unreadable' || calls.startedAt === null)
    return (
      <p className="tm-cap" data-time-state="">
        {calls.status === 'unreadable'
          ? `Calls cannot be read for this ferret: ${calls.note ?? 'its transcript could not be read.'}`
          : 'No events yet: nothing has been recorded for this ferret.'}
      </p>
    );
  const startMs = Date.parse(calls.startedAt);
  const lastMs = Math.max(0, ...calls.slowest.map(row => row.to), ...calls.heaviest.map(row => row.to));
  const day = clockStyle(startMs, startMs + lastMs, 3_600_000, zone).day;
  const clock = (offset: number): string => clockText(startMs + offset, zone, { seconds: false, day });
  const meter = calls.meter.state === 'on';
  const slowest = slowestList(calls, withoutWaiting);
  return (
    <div data-time-calls="">
      {read.kind === 'ready' && read.since !== undefined ? (
        <p className="tm-mut" data-time-stale="">
          Not updated since {clockText(read.since, zone, { seconds: false, day: false })}
        </p>
      ) : null}
      {calls.status === 'partial' ? (
        <p className="tm-warn" data-time-state="">
          Read so far. {calls.note ?? 'The end of the transcript is not counted yet.'}
        </p>
      ) : null}
      <p className="tm-say" data-time-say="">
        {callsHeadline(calls)}
      </p>
      <Section title="Slowest calls">
        <label className="tm-check">
          <input checked={withoutWaiting} onChange={event => setWithoutWaiting(event.target.checked)} type="checkbox" />
          Without waiting
        </label>
        {slowest.length === 0 ? (
          calls.callsTotal === 0 ? null : (
            <p className="tm-cap">Only waits are listed: turn off "Without waiting" to see them.</p>
          )
        ) : (
          <CallList clock={clock} kind="slowest" meter={meter} onShow={onShow} rows={slowest} />
        )}
        {meter && someBlank(slowest) ? <p className="tm-cap">{BLANK_LINE}</p> : null}
        {meter ? null : (
          <p className="tm-cap" data-calls-nometer="">
            {calls.meter.why}
          </p>
        )}
      </Section>
      {meter && calls.heaviest.length > 0 ? (
        <Section title="Heaviest commands">
          <CallList clock={clock} kind="heaviest" meter onShow={onShow} rows={calls.heaviest} />
          <p className="tm-cap">The most CPU and the most memory among the longest commands that were measured.</p>
        </Section>
      ) : null}
      <Section title="By tool">
        <ToolTable calls={calls} />
        <p className="tm-cap">
          Memory is the largest single process, at least. Tokens and dollars per tool are in{' '}
          {openContext === undefined ? (
            "Context's tool table"
          ) : (
            <button className="tm-link" onClick={openContext} type="button">
              Context's tool table
            </button>
          )}
          .
        </p>
      </Section>
    </div>
  );
}
