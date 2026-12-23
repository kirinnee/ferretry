/**
 * "WAITING ON YOU": one plain list of every ask waiting on the owner across this machine's ferrets, newest first, each with
 * the same answer controls as in the ferret's chat. Not an agenda: no tabs, no kinds, no tracking.
 *
 * With the Agenda off, one quiet sentence says that notices show only with the Agenda on (the questions themselves show here,
 * empty list included). With the Agenda plugin on, Agenda is where the asks are (its page and its Needs you list), so this page says that and
 * links there instead of drawing a second list.
 */
import { daemonHomeHref, useAppHook, useOptionalRouter } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from './agenda-on.ts';
import { type AsksClient, readEveryBoard } from './asks-api.ts';
import { AsksList } from './asks-list.tsx';
import { newestFirst } from './asks-model.ts';
import { useAsks } from './use-asks.ts';

export interface WaitingScreenProps {
  readonly client: AsksClient;
  readonly daemon: string | undefined;
}

const PAGE = 'mx-auto flex w-full min-w-0 max-w-prose flex-col gap-4 p-4';

export function WaitingScreen({ client, daemon }: WaitingScreenProps) {
  const router = useOptionalRouter();
  const agendaOn = useAppHook(daemon, AGENDA_PROVIDES, AGENDA_PLUGIN) !== undefined;
  const home = daemon === undefined ? '' : daemonHomeHref(daemon);
  if (agendaOn)
    return (
      <main className={PAGE} data-waiting-on-you="agenda">
        <h1 className="m-0 text-lg font-semibold text-fg">Waiting on you</h1>
        <p className="m-0 text-cell leading-base text-muted">
          Agenda is on, so your asks are listed there, not here.{' '}
          <RouteLink
            className="underline"
            to={`${home}/agenda`}
            {...(router === null ? {} : { onNavigate: router.navigate })}
          >
            Open Agenda
          </RouteLink>
        </p>
      </main>
    );
  return <Everything client={client} daemon={daemon} />;
}

function Everything({ client, daemon }: WaitingScreenProps) {
  const router = useOptionalRouter();
  const view = useAsks(client, quiet => readEveryBoard(client, { quiet }));
  const home = daemon === undefined ? '' : daemonHomeHref(daemon);
  return (
    <main className={PAGE} data-waiting-on-you="">
      <h1 className="m-0 text-lg font-semibold text-fg">Waiting on you</h1>
      <p className="m-0 text-cell leading-base text-muted" data-notices-need-agenda="">
        Notices from your ferrets and this machine show only with the Agenda on.
      </p>
      <AsksList
        asks={newestFirst}
        empty="Nothing is waiting on you."
        ferretLink={ask => (
          <RouteLink
            className="min-w-0 break-words font-semibold text-fg underline"
            data-ask-ferret={ask.ferret.id}
            to={`${home}/ferrets/${encodeURIComponent(ask.ferret.id)}/chat`}
            {...(router === null ? {} : { onNavigate: router.navigate })}
          >
            {ask.ferret.name}
          </RouteLink>
        )}
        view={view}
      />
    </main>
  );
}
