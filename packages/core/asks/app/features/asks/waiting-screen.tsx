/**
 * THE INBOX WITHOUT AN AGENDA: one plain list of every ask waiting on the owner across this machine's ferrets, oldest first, each with
 * the same answer controls as in the ferret's chat. Not an agenda: no tabs, no kinds, no tracking, and nothing on it speaks of agendas
 * (the Agenda's own page is the Inbox when it is on, under the same name and in the same place).
 *
 * This address also stays while the Agenda is on (a notification, an old link): there it goes on to the Inbox at once (and links there, should the way be shut).
 */
import { daemonHomeHref, useAppHook, useOptionalRouter, useOwnOverlayHead, useRequestCardAsks } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { useEffect } from 'react';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from './agenda-on.ts';
import { type AsksClient, readEveryBoard } from './asks-api.ts';
import { callsignWords } from '../requests/requests-who.ts';
import { controlOf } from './asks-model.ts';
import { RequestRows } from './requests-rows.tsx';
import { useAsks } from './use-asks.ts';
import { useQuestions } from './use-questions.ts';
import { useRequestRows } from '../requests/use-request-rows.ts';

export interface WaitingScreenProps {
  readonly client: AsksClient;
  readonly daemon: string | undefined;
}

const PAGE = 'flex w-full min-w-0 flex-col gap-3 p-3';

export function WaitingScreen({ client, daemon }: WaitingScreenProps) {
  const router = useOptionalRouter();
  const agendaOn = useAppHook(daemon, AGENDA_PROVIDES, AGENDA_PLUGIN) !== undefined;
  const home = daemon === undefined ? '' : daemonHomeHref(daemon);
  const navigate = router?.navigate;
  useEffect(() => {
    if (agendaOn) navigate?.(`${home}/agenda`, { replace: true });
  }, [agendaOn, navigate, home]);
  if (agendaOn)
    return (
      <main className={PAGE} data-waiting-on-you="agenda">
        <h1 className="sr-only">Inbox</h1>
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
  const requests = useRequestRows(client);
  const cards = useRequestCardAsks(daemon ?? '');
  const home = daemon === undefined ? '' : daemonHomeHref(daemon);
  // The page brings its own line and X (see RequestRows): the sheet draws no title bar over it, so there is ONE head and ONE X.
  useOwnOverlayHead();
  return (
    // Edge to edge in the sheet, like the Inbox with an Agenda: the line and the rows keep the margins themselves.
    <main className="flex w-full min-w-0 flex-col" data-edge-to-edge="" data-waiting-on-you="">
      <h1 className="sr-only">Inbox</h1>
      <RequestRows
        asks={view}
        cards={cards}
        daemon={daemon}
        ferretLink={ask => (
          <RouteLink
            className="min-w-0 break-words font-semibold text-fg underline"
            data-ask-ferret={ask.ferret.id}
            to={`${home}/ferrets/${encodeURIComponent(ask.ferret.id)}/chat`}
            {...(router === null ? {} : { onNavigate: router.navigate })}
          >
            {callsignWords(ask.ferret.name)}
          </RouteLink>
        )}
        answerLink={ask =>
          controlOf(ask.item).kind === 'reply' ? (
            <RouteLink
              className="kt-btn min-h-[44px] w-full justify-center"
              data-ask-answer={`${ask.ferret.id}/${ask.item.id}`}
              to={`${home}/ferrets/${encodeURIComponent(ask.ferret.id)}/chat`}
              {...(router === null ? {} : { onNavigate: router.navigate })}
            >
              Answer
            </RouteLink>
          ) : null
        }
        questions={questions}
        requests={requests}
      />
    </main>
  );
}
