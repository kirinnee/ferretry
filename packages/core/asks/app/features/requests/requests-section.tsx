/**
 * THE REQUESTS: what a ferret or this machine is standing still for, drawn from the core's own list (`requests-rows.ts`), with the Agenda on or
 * off. A Request is not an agenda item: it has a short life, its own card and its own count, and it never stands in an Agenda list.
 *
 * A press goes to the card on top where there is one (the shell's Requests modal, `openRequest`). A Request with no card opens in the
 * Agenda when the Agenda is on; with it off, it is read here, in the row. An ended or answered Request stays listed, marked, open to read.
 */
import { daemonHomeHref, openRequest, useOptionalRouter } from '@ferretry/app';
import { ConfirmToSee, Loading } from '@ferretry/app/ui';
import { RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import type { AskRow } from '../../../contract/v2/index.ts';
import { reasonOf } from '../asks/asks-api.ts';
import { sinceLabel } from '../asks/asks-model.ts';
import type { RequestRowsView } from './use-request-rows.ts';

export interface RequestsSectionProps {
  readonly view: RequestRowsView;
  readonly daemon: string | undefined;
  /** The asks (`A3`) that have a card on top. */
  readonly cards: ReadonlySet<string>;
  /** The Agenda plugin is on: a Request with no card opens there. */
  readonly agendaOn: boolean;
  /** Said when nothing is waiting; `null`: said nowhere (the page says it once for everything that waits). */
  readonly empty?: string | null;
  /** Requests the page draws elsewhere as a whole card (the Agenda is off and the ask has no card on top): not drawn again as a row. */
  readonly hide?: ReadonlySet<string>;
  /** The press of "Confirm it's you": the page reads every list again, not only this one. */
  readonly onConfirm?: () => void;
}

const NOW = (): Date => new Date();

/** What a row of the "ended" list says it is. */
const endedWord = (row: AskRow): string => (row.state === 'answered' ? 'Answered' : 'Ended');

/** When a parked Request comes back, in the device's own words ("Back tomorrow 9:00 AM"). */
const backAt = (row: AskRow): string =>
  row.snoozedUntil === undefined
    ? ''
    : `Back ${new Date(row.snoozedUntil).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;

/** One parked Request: what it is, when it comes back, and the one button that brings it back now. */
function LaterRow({ row, view }: { readonly row: AskRow; readonly view: RequestRowsView }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <li
      className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 rounded-card border border-line bg-surface p-3"
      data-request={row.id}
      data-request-state="later"
    >
      <span className="min-w-0 break-words font-semibold text-fg">{row.title}</span>
      <span className="text-cell text-muted" data-request-back="">
        {backAt(row)}
      </span>
      <button
        className="cursor-pointer border-0 bg-transparent p-0 text-cell text-fg underline disabled:opacity-50"
        data-request-bring-back=""
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setFailed(null);
          view.bringBack(row.id).then(
            () => setBusy(false),
            (error: unknown) => {
              setBusy(false);
              setFailed(reasonOf(error));
            },
          );
        }}
        type="button"
      >
        Bring back
      </button>
      {failed === null ? null : (
        <span className="text-cell text-err" data-request-failed="" role="alert">
          Could not bring it back: {failed}
        </span>
      )}
    </li>
  );
}

function Row({
  row,
  daemon,
  hasCard,
  agendaOn,
  ended,
  view,
}: {
  readonly view: RequestRowsView;
  readonly row: AskRow;
  readonly daemon: string | undefined;
  readonly hasCard: boolean;
  readonly agendaOn: boolean;
  readonly ended: boolean;
}) {
  const router = useOptionalRouter();
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = (run: () => Promise<void>): void => {
    setBusy(true);
    run().then(
      () => setBusy(false),
      () => setBusy(false),
    );
  };
  const home = daemon === undefined ? '' : daemonHomeHref(daemon);
  const since = sinceLabel(row.at, NOW());
  return (
    <li
      className="flex min-w-0 flex-col gap-1 rounded-card border border-line bg-surface p-3"
      data-request={row.id}
      data-request-state={ended ? 'ended' : 'open'}
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-0 break-words font-semibold text-fg">{row.title}</span>
        {ended ? (
          <span className="text-cell text-muted" data-request-mark="">
            {endedWord(row)}
          </span>
        ) : null}
        {since === '' ? null : <span className="text-cell text-muted">{since}</span>}
      </div>
      {row.summary === undefined || (ended && !read) ? null : (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-muted">{row.summary}</p>
      )}
      <div className="flex flex-wrap gap-3 text-cell">
        {ended ? (
          <button
            aria-expanded={read}
            className="cursor-pointer border-0 bg-transparent p-0 text-fg underline"
            onClick={() => setRead(value => !value)}
            type="button"
          >
            {read ? 'Close' : 'Read'}
          </button>
        ) : hasCard && daemon !== undefined ? (
          <button
            className="cursor-pointer border-0 bg-transparent p-0 font-semibold text-fg underline"
            data-request-open=""
            onClick={() => openRequest({ daemon, ask: row.id })}
            type="button"
          >
            Open
          </button>
        ) : agendaOn ? (
          <RouteLink
            className="text-fg underline"
            data-request-open=""
            to={`${home}/agenda?ask=${encodeURIComponent(row.id)}`}
            {...(router === null ? {} : { onNavigate: router.navigate })}
          >
            Open
          </RouteLink>
        ) : null}
        {ended ? null : (
          <button
            className="cursor-pointer border-0 bg-transparent p-0 text-muted underline disabled:opacity-50"
            data-request-later=""
            disabled={busy}
            onClick={() => act(() => view.later(row.id))}
            type="button"
          >
            Later
          </button>
        )}
        {row.putAway === true ? (
          <button
            className="cursor-pointer border-0 bg-transparent p-0 text-muted underline disabled:opacity-50"
            data-request-put-away=""
            disabled={busy}
            onClick={() => act(() => view.putAway(row.id))}
            type="button"
          >
            Put away
          </button>
        ) : null}
      </div>
    </li>
  );
}

export function RequestsSection({
  view,
  daemon,
  cards,
  agendaOn,
  empty = 'No Request is waiting on you.',
  hide,
  onConfirm,
}: RequestsSectionProps) {
  const { read } = view;
  if (read.status === 'loading') return <Loading kind="page" compact label="Reading your Requests" />;
  if (read.status === 'confirm')
    return (
      <ConfirmToSee
        line="This machine asks for your passkey before it shows what is waiting on you."
        onConfirm={onConfirm ?? (() => view.refresh(true))}
      />
    );
  if (read.status === 'failed')
    return (
      <p className="m-0 min-w-0 break-words text-cell leading-base text-err" role="alert">
        Could not read your Requests: {read.message}
      </p>
    );
  const shownOpen = read.open.filter(row => hide?.has(row.id) !== true || cards.has(row.id));
  return (
    <section aria-label="Requests" className="flex min-w-0 flex-col gap-3" data-requests="">
      {shownOpen.length === 0 ? (
        empty === null || read.open.length > 0 ? null : (
          <p className="m-0 min-w-0 text-cell leading-base text-muted" data-requests-empty="">
            {empty}
          </p>
        )
      ) : (
        <ul className="m-0 flex min-w-0 list-none flex-col gap-3 p-0" data-requests-open="">
          {shownOpen.map(row => (
            <Row
              agendaOn={agendaOn}
              daemon={daemon}
              ended={false}
              hasCard={cards.has(row.id)}
              key={row.id}
              row={row}
              view={view}
            />
          ))}
        </ul>
      )}
      {read.moreOpen ? (
        <p className="m-0 text-cell text-muted" data-requests-more="">
          More Requests wait than are listed here.
        </p>
      ) : null}
      {read.later.length === 0 ? null : (
        // Closed by default and not counted in the number: a Request on Later is not waiting on the owner, but it stands somewhere he can take it back.
        <details className="min-w-0" data-requests-later="">
          <summary className="cursor-pointer text-base font-semibold text-fg">Later ({read.later.length})</summary>
          <ul className="m-0 mt-3 flex min-w-0 list-none flex-col gap-3 p-0">
            {read.later.map(row => (
              <LaterRow key={row.id} row={row} view={view} />
            ))}
          </ul>
        </details>
      )}
      {read.ended.length === 0 ? null : (
        <>
          <h2 className="m-0 text-base font-semibold text-fg">Ended</h2>
          <ul className="m-0 flex min-w-0 list-none flex-col gap-3 p-0" data-requests-ended="">
            {read.ended.map(row => (
              <Row agendaOn={agendaOn} daemon={daemon} ended hasCard={false} key={row.id} row={row} view={view} />
            ))}
          </ul>
        </>
      )}
      {read.unreadable === 0 ? null : (
        <p className="m-0 text-cell leading-base text-err" data-requests-unread="" role="alert">
          {read.unreadable === 1 ? '1 Request' : `${String(read.unreadable)} Requests`} could not be read by this app.
        </p>
      )}
    </section>
  );
}
