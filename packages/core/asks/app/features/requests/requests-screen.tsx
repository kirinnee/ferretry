/**
 * THE REQUESTS PAGE (it was "Waiting on you"): what a ferret or this machine is standing still for, from the core's own list, with its
 * own entry and number, the Agenda on or off. A Request is not an agenda item (owner, 25 Dec 2026).
 *
 * With the Agenda ON the page holds the Requests only: everything else is the Agenda's. With it OFF the Requests stand on top, and below
 * them the page is what it was: the questions and asks that wait on the owner across this machine's ferrets, each with the same answer
 * controls as in the ferret's chat, and one sentence that notices show only with the Agenda on (said only when the plugin list POSITIVELY
 * says Agenda is not there: "no Agenda hook" alone is also true while the list is unread or the connection is lost).
 */
import { daemonHomeHref, useAppHook, useOptionalRouter, usePluginOffered } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from '../asks/agenda-on.ts';
import { type AsksClient, readEveryBoard } from '../asks/asks-api.ts';
import { AsksList } from '../asks/asks-list.tsx';
import { newestFirst } from '../asks/asks-model.ts';
import { QuestionList } from '../asks/question-list.tsx';
import { useAsks } from '../asks/use-asks.ts';
import { useQuestions } from '../asks/use-questions.ts';
import { RequestsSection } from './requests-section.tsx';
import { closingSentence, waitingCount, waitingLine } from './waiting-count.ts';
import { useCardAsks } from './use-card-asks.ts';
import { useRequestRows } from './use-request-rows.ts';

export interface RequestsScreenProps {
  readonly client: AsksClient;
  readonly daemon: string | undefined;
}

const PAGE = 'mx-auto flex w-full min-w-0 max-w-prose flex-col gap-4 p-4';

export function RequestsScreen({ client, daemon }: RequestsScreenProps) {
  const agendaOn = useAppHook(daemon, AGENDA_PROVIDES, AGENDA_PLUGIN) !== undefined;
  const rows = useRequestRows(client);
  const cards = useCardAsks(daemon);
  if (agendaOn) {
    const requests = rows.read.status === 'ready' ? rows.read.open : [];
    const count = waitingCount({ requests, asks: [], questions: 0, agendaOn: true });
    return (
      <main className={PAGE} data-requests-count={count} data-requests-page="agenda">
        <h1 className="m-0 text-lg font-semibold text-fg">Requests</h1>
        <RequestsSection
          agendaOn
          cards={cards}
          daemon={daemon}
          line={rows.read.status === 'ready' ? waitingLine(count, requests.length) : null}
          view={rows}
        />
      </main>
    );
  }
  return <WithoutAgenda cards={cards} client={client} daemon={daemon} rows={rows} />;
}

function WithoutAgenda({
  client,
  daemon,
  rows,
  cards,
}: RequestsScreenProps & {
  readonly rows: ReturnType<typeof useRequestRows>;
  readonly cards: ReadonlySet<string>;
}) {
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
  // A Request stands once: an ask that is one of the Requests above is not drawn again below.
  // A Request that has a card on top is a row above, with its Open: it is not drawn again as an ask below. One with no card (the Agenda is off
  // and nothing opens it) stays the whole ask below, with its answer controls, and is not drawn again as a row.
  const requestsWithCard = new Set<string>(
    rows.read.status === 'ready' ? rows.read.open.filter(row => cards.has(row.id)).map(row => row.id) : [],
  );
  const drawnBelow = new Set<string>(
    view.read.status === 'ready' ? view.read.asks.map(ask => ask.item.id).filter(id => !requestsWithCard.has(id)) : [],
  );
  const rowsConfirm = rows.read.status === 'confirm';
  // One button on the page, whichever list was refused: it reads every list again.
  const confirmAll = () => {
    rows.refresh(true);
    view.refresh(true);
  };
  // The count (the menu wears the same one) and the closing sentence, said once by the last list.
  const requests = rows.read.status === 'ready' ? rows.read.open : [];
  const count = waitingCount({
    requests,
    asks: view.read.status === 'ready' ? view.read.asks.map(ask => ({ id: ask.item.id })) : [],
    questions: questions.read.status === 'ready' ? questions.read.questions.length : 0,
    agendaOn: false,
  });
  return (
    <main className={PAGE} data-requests-count={count} data-requests-page="">
      <h1 className="m-0 text-lg font-semibold text-fg">Requests</h1>
      <RequestsSection
        agendaOn={false}
        cards={cards}
        closing={false}
        daemon={daemon}
        hide={drawnBelow}
        line={rows.read.status === 'ready' ? waitingLine(count, requests.length) : null}
        onConfirm={confirmAll}
        view={rows}
      />
      {agendaMissing ? (
        <p className="m-0 text-cell leading-base text-muted" data-notices-need-agenda="">
          Notices from your ferrets and this machine show only with the Agenda on.
        </p>
      ) : null}
      <QuestionList asksToo={rowsConfirm || read.status === 'confirm' || read.status === 'loading'} view={questions} />
      {rowsConfirm || (noAsks && !nothing) ? null : (
        <AsksList
          asks={ready => newestFirst(ready).filter(ask => !requestsWithCard.has(ask.item.id))}
          empty={closingSentence(requests.length)}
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
