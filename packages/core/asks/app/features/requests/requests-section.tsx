/**
 * THE REQUESTS: what a ferret or this machine is standing still for, drawn from the core's own list (`requests-rows.ts`), with the Agenda on or
 * off. A Request is not an agenda item: it has a short life, its own card and its own count, and it never stands in an Agenda list.
 *
 * Every row says WHO asks (a ferret's name, or "This computer") and WHEN, in the same place, then its buttons: Open is the one button (the
 * app's ordinary primary), Later and Put away are quiet ones. A press goes to the card on top where there is one (the shell's Requests modal,
 * `openRequest`). A Request with no card opens in the Agenda when the Agenda is on; with it off, it is read here, in the row. What was put on
 * Later stands in a closed group of its own, and what ended in a folded one: both quieter than what waits.
 */
import { daemonHomeHref, openRequest, useOptionalRouter } from '@ferretry/app';
import { Button, ConfirmToSee, Loading, RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import type { AskRow } from '../../../contract/v2/index.ts';
import { reasonOf } from '../asks/asks-api.ts';
import { sinceLabel, untilLabel } from '../asks/asks-model.ts';
import { whoAsks } from './requests-who.ts';
import type { RequestRowsView } from './use-request-rows.ts';
import { closingSentence } from './waiting-count.ts';

export interface RequestsSectionProps {
  readonly view: RequestRowsView;
  readonly daemon: string | undefined;
  /** The asks (`A3`) that have a card on top. */
  readonly cards: ReadonlySet<string>;
  /** The Agenda plugin is on: a Request with no card opens there. */
  readonly agendaOn: boolean;
  /** The line at the top: the number, in a sentence (`waitingLine`); `null` when nothing waits. */
  readonly line?: string | null;
  /** Say the closing sentence after the lists (the page with the Agenda ON does; with it OFF the list of asks below says it). */
  readonly closing?: boolean;
  /** Requests the page draws elsewhere as a whole card (the Agenda is off and the ask has no card on top): not drawn again as a row. */
  readonly hide?: ReadonlySet<string>;
  /** The press of "Confirm it's you": the page reads every list again, not only this one. */
  readonly onConfirm?: () => void;
}

const NOW = (): Date => new Date();

/** What a row of the "ended" list says it is. */
const endedWord = (row: AskRow): string => (row.state === 'answered' ? 'Answered' : 'Ended');

const ROW = 'flex min-w-0 flex-col gap-2 rounded-panel border border-line bg-surface p-3';
const META = 'm-0 min-w-0 break-words text-cell leading-base text-muted';

/** One row's two facts, always on one line under the title, in the same place in every row: who asks, and when. */
function Meta({ who, when }: { readonly who: string; readonly when: readonly string[] }) {
  return (
    <p className={META} data-request-meta="">
      <span data-request-who="">{who}</span>
      {when
        .filter(part => part !== '')
        .map(part => (
          <span key={part}>
            {' · '}
            <span className="whitespace-nowrap">{part}</span>
          </span>
        ))}
    </p>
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
  const [failed, setFailed] = useState<string | null>(null);
  const act = (run: () => Promise<void>): void => {
    setBusy(true);
    setFailed(null);
    run().then(
      () => setBusy(false),
      (error: unknown) => {
        setBusy(false);
        setFailed(reasonOf(error));
      },
    );
  };
  const home = daemon === undefined ? '' : daemonHomeHref(daemon);
  const since = sinceLabel(row.at, NOW());
  return (
    <li className={ROW} data-request={row.id} data-request-state={ended ? 'ended' : 'open'}>
      <span className="min-w-0 break-words font-semibold text-fg">{row.title}</span>
      <Meta when={ended ? [endedWord(row), since] : [since]} who={whoAsks(row, view.names)} />
      {row.summary === undefined || (ended && !read) ? null : (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-muted">{row.summary}</p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        {ended ? (
          <Button aria-expanded={read} onClick={() => setRead(value => !value)} variant="secondary">
            {read ? 'Close' : 'Read'}
          </Button>
        ) : hasCard && daemon !== undefined ? (
          <Button data-request-open="" onClick={() => openRequest({ daemon, ask: row.id })} variant="primary">
            Open
          </Button>
        ) : agendaOn ? (
          <RouteLink
            className="kt-btn"
            data-request-open=""
            data-variant="primary"
            to={`${home}/agenda?ask=${encodeURIComponent(row.id)}`}
            {...(router === null ? {} : { onNavigate: router.navigate })}
          >
            Open
          </RouteLink>
        ) : null}
        {ended ? null : (
          <Button
            data-request-later=""
            disabled={busy}
            onClick={() => act(() => view.later(row.id))}
            variant="secondary"
          >
            Later
          </Button>
        )}
        {row.putAway === true ? (
          <span className="flex min-w-0 flex-col items-start gap-1">
            <Button
              data-request-put-away=""
              disabled={busy}
              onClick={() => act(() => view.putAway(row.id))}
              variant="secondary"
            >
              Put away
            </Button>
            <span className="text-cell text-muted" data-request-put-away-says="">
              Takes it off this page.
            </span>
          </span>
        ) : null}
      </div>
      {failed === null ? null : (
        <span className="text-cell text-err" data-request-failed="" role="alert">
          {failed}
        </span>
      )}
    </li>
  );
}

/** One parked Request: what it is, who asked, when it comes back, and the one button that brings it back now. */
function LaterRow({ row, view }: { readonly row: AskRow; readonly view: RequestRowsView }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const back = row.snoozedUntil === undefined ? '' : `Back ${untilLabel(row.snoozedUntil, NOW())}`;
  return (
    <li className={ROW} data-request={row.id} data-request-state="later">
      <span className="min-w-0 break-words font-semibold text-fg">{row.title}</span>
      <Meta when={[back]} who={whoAsks(row, view.names)} />
      <div className="flex flex-wrap items-start gap-2">
        <Button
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
          variant="secondary"
        >
          Bring back
        </Button>
      </div>
      {failed === null ? null : (
        <span className="text-cell text-err" data-request-failed="" role="alert">
          Could not bring it back: {failed}
        </span>
      )}
    </li>
  );
}

export function RequestsSection({
  view,
  daemon,
  cards,
  agendaOn,
  line = null,
  closing = true,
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
      {line === null ? null : (
        <p className="m-0 min-w-0 text-base font-semibold text-fg" data-requests-line="">
          {line}
        </p>
      )}
      {shownOpen.length === 0 ? null : (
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
        // Closed by default and not counted in the number: a Request on Later is not waiting on the owner now, but it stands somewhere he can take it back.
        <details className="min-w-0" data-requests-later="">
          <summary className="cursor-pointer text-cell font-semibold text-muted">Later ({read.later.length})</summary>
          <ul className="m-0 mt-3 flex min-w-0 list-none flex-col gap-3 p-0">
            {read.later.map(row => (
              <LaterRow key={row.id} row={row} view={view} />
            ))}
          </ul>
        </details>
      )}
      {read.ended.length === 0 ? null : (
        <details className="min-w-0" data-requests-ended-group="">
          <summary className="cursor-pointer text-cell font-semibold text-muted">Ended ({read.ended.length})</summary>
          <ul className="m-0 mt-3 flex min-w-0 list-none flex-col gap-3 p-0" data-requests-ended="">
            {read.ended.map(row => (
              <Row agendaOn={agendaOn} daemon={daemon} ended hasCard={false} key={row.id} row={row} view={view} />
            ))}
          </ul>
        </details>
      )}
      {closing ? (
        <p className="m-0 min-w-0 text-cell leading-base text-muted" data-requests-closing="">
          {closingSentence(read.open.length)}
        </p>
      ) : null}
      {read.unreadable === 0 ? null : (
        <p className="m-0 text-cell leading-base text-err" data-requests-unread="" role="alert">
          {read.unreadable === 1 ? '1 Request' : `${String(read.unreadable)} Requests`} could not be read by this app.
        </p>
      )}
    </section>
  );
}
