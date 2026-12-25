/**
 * "WAITING ON YOU": one plain list of every ask waiting on the owner across this machine's ferrets, newest first, each with
 * the same answer controls as in the ferret's chat. Not an agenda: no tabs, no kinds, no tracking.
 *
 * With the Agenda plugin POSITIVELY not offered (the machine's plugin list says it is off or absent), one quiet sentence says that
 * notices show only with the Agenda on (the questions themselves show here, empty list included). "No Agenda hook" alone is not
 * enough: it is also true while the list is unread, the connection is lost or the builds differ, when Agenda may well be on. With the Agenda plugin on, Agenda is where the asks are (its page and its Needs you list), so this page says that and
 * links there instead of drawing a second list.
 */
import { daemonHomeHref, useAppHook, useOptionalRouter, usePluginOffered } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from './agenda-on.ts';
import { type AsksClient, readEveryBoard } from './asks-api.ts';
import { AsksList } from './asks-list.tsx';
import { newestFirst } from './asks-model.ts';
import { QuestionList } from './question-list.tsx';
import { useAsks } from './use-asks.ts';
import { useQuestions } from './use-questions.ts';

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
  const questions = useQuestions(client, 'all');
  // "Nothing is waiting on you" is said of BOTH lists, so only when both were read and hold nothing.
  const { read } = view;
  const noAsks = read.status === 'ready' && read.asks.length === 0 && read.unread.length === 0;
  const nothing = noAsks && questions.read.status === 'ready' && questions.read.questions.length === 0;
  // Said only when the plugin list positively says Agenda is not there: an unread list or a lost connection must not claim it.
  const agendaMissing = !usePluginOffered(daemon, AGENDA_PLUGIN);
  const home = daemon === undefined ? '' : daemonHomeHref(daemon);
  return (
    <main className={PAGE} data-waiting-on-you="">
      <h1 className="m-0 text-lg font-semibold text-fg">Waiting on you</h1>
      {agendaMissing ? (
        <p className="m-0 text-cell leading-base text-muted" data-notices-need-agenda="">
          Notices from your ferrets and this machine show only with the Agenda on.
        </p>
      ) : null}
      <QuestionList asksToo={read.status === 'confirm' || read.status === 'loading'} view={questions} />
      {noAsks && !nothing ? null : (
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
      )}
    </main>
  );
}
