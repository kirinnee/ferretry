/**
 * THE INBOX WITHOUT AN AGENDA: one plain list of every ask waiting on the owner across this machine's ferrets, newest first, each with
 * the same answer controls as in the ferret's chat. Not an agenda: no tabs, no kinds, no tracking, and nothing on it speaks of agendas
 * (the Agenda's own page is the Inbox when it is on, under the same name and in the same place).
 *
 * This address also stays while the Agenda is on (a notification, an old link): there it says where the Inbox is and links there.
 */
import { daemonHomeHref, useAppHook, useOptionalRouter } from '@ferretry/app';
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
        <h1 className="m-0 text-lg font-semibold text-fg">Inbox</h1>
        <p className="m-0 text-cell leading-base text-muted">
          Your asks are listed in the Inbox.{' '}
          <RouteLink
            className="underline"
            to={`${home}/agenda`}
            {...(router === null ? {} : { onNavigate: router.navigate })}
          >
            Open the Inbox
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
  const home = daemon === undefined ? '' : daemonHomeHref(daemon);
  return (
    <main className={PAGE} data-waiting-on-you="">
      <h1 className="m-0 text-lg font-semibold text-fg">Inbox</h1>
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
