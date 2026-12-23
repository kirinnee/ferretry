/**
 * INSIGHTS › SYSTEM: how is this computer, and what is slowing the ferrets down? One daemon answer (`GET /v1/usage/system`), asked
 * again every ten seconds while the page is visible. The headline is the worst thing first; four tiles; each ferret's memory now;
 * what is waiting. A number the daemon did not read says "Not known", and a tile is coloured only when the daemon says it is a
 * problem, always with a word. Nothing is measured here and nothing is invented.
 */
import { requestSidePanel } from '@ferretry/app';
import { Button, Fold, FoldControls, FoldPage } from '@ferretry/app/ui';
import { useState } from 'react';
import type { SystemView } from '../../../contract/index.ts';
import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import {
  type DaemonConnection,
  daemonFerretPath,
  daemonLimitsPath,
  daemonPerformancePath,
  daemonWardenPath,
  type UsageClient,
} from '../../shell.ts';
import { clockText } from '../time/format.ts';
import { Section } from '../time/time-section.tsx';
import { LastHour } from './last-hour.tsx';
import {
  bytesText,
  closedLine,
  ferretsLine,
  ferretsUnknown,
  HOLD_WHY,
  hourLine,
  RESTART_WHY,
  tilesOf,
  waitingLine,
} from './system-model.ts';
import { useSystem } from './use-system.ts';

const FIRST = 10;

type Ferrets = Extract<SystemView['ferrets'], { known: true }>['rows'];

function FerretTable({ rows, open }: { readonly rows: Ferrets; readonly open: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <>
      <table className="tm-pt" data-system-ferrets="">
        <thead>
          <tr>
            {['Ferret', 'Memory now', 'Its cap', 'State'].map(head => (
              <th key={head} scope="col">
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map(row => (
            <tr key={row.id}>
              <td>
                <button className="sy-name" onClick={() => open(row.id)} title="Open its Time" type="button">
                  {row.name}
                </button>
              </td>
              <td className="sy-wide" data-label="Memory now">
                {row.memoryBytes === null ? 'Not known' : bytesText(row.memoryBytes)}
              </td>
              <td className="sy-wide" data-label="Its cap">
                {row.capBytes === undefined
                  ? 'Not known'
                  : row.capBytes === null
                    ? 'No limit'
                    : bytesText(row.capBytes)}
              </td>
              <td className="sy-line">
                {row.memoryBytes === null
                  ? 'Not known'
                  : `${bytesText(row.memoryBytes)}${row.capBytes === undefined ? '' : row.capBytes === null ? ', no limit' : ` of ${bytesText(row.capBytes)}`}`}
              </td>
              <td data-empty={row.slowed ? undefined : ''} data-label="State" data-slowed={row.slowed ? '' : undefined}>
                {row.slowed ? 'Slowed' : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > FIRST && !all ? (
        <Button className="tm-all" onClick={() => setAll(true)} size="sm" type="button">
          Show all {rows.length}
        </Button>
      ) : null}
    </>
  );
}

function Waiting({ view, zone }: { readonly view: SystemView; readonly zone: string }) {
  const { hold, waiting } = view;
  const at = (iso: string): string => clockText(Date.parse(iso), zone, { seconds: false, day: true });
  const held = hold !== null && (hold.holdStarts || hold.shedOptional);
  const unknown = [
    ...(hold === null ? ['Not known: whether new ferrets are being held.'] : []),
    ...(waiting.restarts === null ? ['Not known: which ferrets wait to restart.'] : []),
    ...(waiting.stopped === null ? ['Not known: which ferrets had a process stopped for too much memory.'] : []),
  ];
  const nothing =
    unknown.length === 0 && !held && (waiting.restarts ?? []).length === 0 && (waiting.stopped ?? []).length === 0;
  return (
    <Fold
      className="sy-sec"
      id="system-waiting"
      level={3}
      title="What is waiting"
      {...closedLine(nothing ? { says: 'nothing is waiting' } : waitingLine(view, at))}
    >
      {nothing ? (
        <p className="tm-cap">Nothing is waiting.</p>
      ) : (
        <>
          <ul className="sy-list" data-system-waiting="">
            {held && hold !== null ? (
              <li>
                <span>
                  {hold.holdStarts ? 'New automatic ferrets are held' : 'Optional background work is paused'}
                  <small>{HOLD_WHY[hold.reason]}</small>
                </span>
              </li>
            ) : null}
            {(waiting.restarts ?? []).map(entry => (
              <li key={`r-${entry.id}`}>
                <span>
                  {entry.name} waits to restart
                  <small>{RESTART_WHY[entry.reason]}</small>
                </span>
                <span className="tm-mut">since {at(entry.since)}</span>
              </li>
            ))}
            {(waiting.stopped ?? []).map(entry => (
              <li key={`s-${entry.id}-${entry.at}`}>
                <span>
                  {entry.name} had a process stopped for too much memory
                  <small>since Ferretry last started, newest first</small>
                </span>
                <span className="tm-mut">at {at(entry.at)}</span>
              </li>
            ))}
          </ul>
          {unknown.map(line => (
            <p className="tm-cap" key={line}>
              {line}
            </p>
          ))}
        </>
      )}
    </Fold>
  );
}

export interface SystemPageProps {
  readonly connection: DaemonConnection;
  readonly client: UsageClient;
  readonly onNavigate: (to: string) => void;
  /** Injectable for deterministic harnesses. */
  readonly pollMs?: number;
}

export function SystemPage({ connection, client, onNavigate, pollMs }: SystemPageProps) {
  const { zone } = useInsightsTimeZone();
  const { read, reload } = useSystem(client, pollMs);
  const daemon = connection.daemonId;
  const openTime = (ferret: string): void => {
    onNavigate(daemonFerretPath(daemon, ferret));
    // The workspace opens after the page does: ask again once it listens (a request nobody hears is dropped).
    for (const delay of [400, 1_200]) setTimeout(() => requestSidePanel({ daemon, ferret, panelId: 'time' }), delay);
  };
  if (read.kind === 'refused')
    return (
      <div className="sy tm-refused" role="alert">
        <p>{read.why}</p>
        {read.tooOld ? null : (
          <Button onClick={reload} size="sm" type="button">
            Try again
          </Button>
        )}
      </div>
    );
  if (read.kind === 'loading')
    return (
      <p className="sy tm-cap" role="status">
        Reading the machine…
      </p>
    );
  const { view } = read;
  return (
    <div className="sy" data-system="">
      <p className="tm-say" data-tone={view.headline.tone} data-system-headline={view.headline.kind}>
        {view.headline.text}
      </p>
      {view.headline.also === undefined ? null : <p className="tm-sub">{view.headline.also}</p>}
      {read.since === undefined ? null : (
        <p className="tm-cap" data-system-stale="">
          Not updated since {clockText(read.since, zone, { seconds: false, day: false })}
        </p>
      )}
      <div className="sy-tiles" data-system-tiles="">
        {tilesOf(view).map(tile => (
          <div className="sy-tile" data-problem={tile.problem ? '' : undefined} data-tile={tile.id} key={tile.id}>
            <h3>{tile.title}</h3>
            <span className="sy-figure">
              <span className="sy-big">{tile.value}</span>
              {tile.flag === undefined ? null : <span className="sy-flag">{tile.flag}</span>}
            </span>
            <span className="tm-mut">{tile.detail}</span>
          </div>
        ))}
      </div>
      <FoldPage page="system">
        <FoldControls className="sy-fold-controls" />
        <Fold
          className="sy-sec"
          id="system-ferrets"
          level={3}
          title="Each ferret now"
          {...closedLine(ferretsLine(view))}
        >
          {!view.ferrets.known ? (
            <p className="tm-cap" data-system-ferrets-unknown="">
              {ferretsUnknown(
                view.ferrets.why,
                view.ferrets.lastLookAt === undefined
                  ? undefined
                  : clockText(Date.parse(view.ferrets.lastLookAt), zone, { seconds: false, day: false }),
              )}
            </p>
          ) : view.ferrets.rows.length === 0 ? (
            <p className="tm-cap">No ferret is running.</p>
          ) : (
            <FerretTable open={openTime} rows={view.ferrets.rows} />
          )}
          <p className="tm-cap">
            Memory is read every 30 seconds. Memory includes files kept in memory for the ferret.
          </p>
          <p className="tm-cap">CPU per ferret is not known yet; Time, Calls shows it per command.</p>
          {view.ferrets.known && view.ferrets.readAt !== undefined ? (
            <p className="tm-cap">
              The daemon last looked at{' '}
              {clockText(Date.parse(view.ferrets.readAt), zone, { seconds: false, day: false })}.
            </p>
          ) : null}
        </Fold>
        <Waiting view={view} zone={zone} />
        <Fold className="sy-sec" id="system-last-hour" level={3} title="Last hour" {...closedLine(hourLine(view))}>
          <LastHour rows={view.history} zone={zone} />
        </Fold>
      </FoldPage>
      <Section title="Settings and tools">
        <div className="sy-links">
          {(
            [
              ['Ferret limits', 'change the memory caps', daemonLimitsPath(daemon)],
              ['Warden', 'what it is watching', daemonWardenPath(daemon)],
              ['Performance', 'profile the daemon', daemonPerformancePath(daemon)],
            ] as const
          ).map(([label, use, path]) => (
            <span key={label}>
              <a
                href={path}
                onClick={event => {
                  event.preventDefault();
                  onNavigate(path);
                }}
              >
                {label}
              </a>
              <span className="tm-mut">: {use}</span>
            </span>
          ))}
        </div>
      </Section>
    </div>
  );
}
