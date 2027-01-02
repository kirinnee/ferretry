/**
 * The `agenda` screen, the ONE INBOX: Requests as the first group of one list of agenda items (an old `?place=` address of the Topics or
 * the Log is the Inbox). The page itself is this half's; the runtime (the client, the ask store, the answers) is the half's one, shared with every view; the open
 * ask's conversation is Conversation's panel in the `agenda.conversation` slot. A push that opens `/agenda?ask=A3` shows that
 * ask's own page.
 */

import { takeFullEntryOut } from '../features/agenda/item/full-entry.ts';
import { askReference } from '@ferretry/core-asks/contract/v2';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback } from 'react';
import { AnsweredLine } from '../components/answered-line.tsx';
import { AgendaBannerSlot } from '../features/agenda/agenda-banner-slot.tsx';
import { AskPage } from '../features/agenda/ask-page.tsx';
import { AskStepsContext } from '../features/agenda/ask-steps.tsx';
import { PlacesPage } from '../features/places/places-page.tsx';
import { useItemOpened } from '../hooks/use-item-opened.tsx';
import { useItemSteps } from '../hooks/use-item-steps.ts';
import { EVERY_FERRET, onwardTo, useNextItem } from '../hooks/use-next-item.ts';
import { useRequestWay } from '../hooks/use-request-way.ts';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { boardOf } from '../lib/ask-answer.ts';
import { askFromSearch } from '../lib/ask-link.ts';
import type { AskRow } from '../../contract/index.ts';
import { type Place, placeHref } from '../lib/places.ts';
import { QuoteSource, useRouter } from '../shell.ts';

export function createAgendaScreen(runtime: AgendaRuntime, fleet?: AgendaFleet) {
  const daemon = runtime.connection.daemonId;
  return function AgendaScreen(_props: ScreenProps) {
    const { navigate } = useRouter();
    const links = useAgendaLinks();
    const itemOpened = useItemOpened({ daemon, client: runtime.client }, fleet);
    const search = typeof window === 'undefined' ? '' : window.location.search;
    const asked = askFromSearch(search);
    const place: Place = 'inbox';
    // Full screen's own history step (an answer given in it) goes first: a replace keeps the state, the mark with it.
    const back = useCallback(
      () => takeFullEntryOut(() => navigate(links.agenda(daemon), { replace: true })),
      [navigate, links],
    );
    const open = useCallback(
      (row: { readonly id: string }, ferret: string) => {
        itemOpened.onOpened(daemon, ferret, row.id);
        navigate(placeHref(links.ask(daemon, ferret, row.id), place));
      },
      [navigate, links, itemOpened],
    );
    const next = useNextItem(runtime, asked ?? '', EVERY_FERRET);
    /** Another item in place of this one. */
    const goTo = useCallback(
      (row: AskRow): void =>
        takeFullEntryOut(() => navigate(placeHref(links.ask(daemon, boardOf(row), row.id), place), { replace: true })),
      [navigate, links],
    );
    const steps = useItemSteps(runtime, asked ?? '', undefined, goTo);
    const onAnswering = useCallback(() => {
      const row = next();
      return onwardTo(row, () => {
        if (row === undefined) back();
        else goTo(row);
      });
    }, [next, back, goTo]);
    const ofRequest = useRequestWay(daemon);
    const openCard = useCallback(
      (id: string) => {
        const card = links.card(daemon, id);
        if (card !== undefined) navigate(card);
      },
      [navigate, links],
    );
    return (
      <AgendaClientContext.Provider value={runtime.client}>
        {itemOpened.host}
        {asked === null ? (
          <PlacesPage
            // Inside the page, never beside it: Answer quickly fills the screen, and what stands above its item takes from the item's height.
            banner={
              <>
                <AnsweredLine />
                <AgendaBannerSlot daemon={daemon} />
              </>
            }
            onOpen={open}
            onOpenCard={openCard}
            runtime={runtime}
          />
        ) : (
          <QuoteSource daemon={daemon} token={askReference(asked)}>
            <AskStepsContext.Provider value={steps}>
              <AskPage
                ask={asked}
                key={asked}
                ofRequest={ofRequest}
                onAnswering={onAnswering}
                onBack={back}
                onItem={goTo}
                runtime={runtime}
              />
            </AskStepsContext.Provider>
          </QuoteSource>
        )}
      </AgendaClientContext.Provider>
    );
  };
}
