/**
 * The `agenda` screen: this machine's three places (Inbox, Topics, Log), the place in the address (`?place=`). An old `?place=requests` link leads to the core Requests page. The page
 * itself is this half's; the runtime (the client, the ask store, the answers) is the half's one, shared with every view; the open
 * ask's conversation is Conversation's panel in the `agenda.conversation` slot. A push that opens `/agenda?ask=A3` shows that
 * ask's own page.
 */

import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect } from 'react';
import { AnsweredLine } from '../components/answered-line.tsx';
import { AgendaBannerSlot } from '../features/agenda/agenda-banner-slot.tsx';
import { AskPage } from '../features/agenda/ask-page.tsx';
import { PlacesPage } from '../features/places/places-page.tsx';
import { useItemOpened } from '../hooks/use-item-opened.tsx';
import { useNextItem } from '../hooks/use-next-item.ts';
import { useRequestWay } from '../hooks/use-request-way.ts';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { boardOf } from '../lib/ask-answer.ts';
import { askFromSearch } from '../lib/ask-link.ts';
import { type Place, placeFromSearch, placeHref } from '../lib/places.ts';
import { useRouter } from '../shell.ts';

export function createAgendaScreen(runtime: AgendaRuntime, fleet?: AgendaFleet) {
  const daemon = runtime.connection.daemonId;
  return function AgendaScreen(_props: ScreenProps) {
    const { navigate } = useRouter();
    const links = useAgendaLinks();
    const itemOpened = useItemOpened({ daemon, client: runtime.client }, fleet);
    const search = typeof window === 'undefined' ? '' : window.location.search;
    const asked = askFromSearch(search);
    const place = placeFromSearch(search);
    const toRequests = new URLSearchParams(search).get('place') === 'requests';
    // A Request is not an agenda item: an old link to the Requests place opens the page that holds them.
    useEffect(() => {
      if (toRequests) navigate(links.requests(daemon), { replace: true });
    }, [toRequests, navigate, links]);
    const back = useCallback(() => navigate(links.agenda(daemon), { replace: true }), [navigate, links]);
    const open = useCallback(
      (row: { readonly id: string }, ferret: string) => {
        itemOpened.onOpened(daemon, ferret, row.id);
        navigate(placeHref(links.ask(daemon, ferret, row.id), place));
      },
      [navigate, links, itemOpened, place],
    );
    const next = useNextItem(runtime, asked ?? '');
    const onAnswering = useCallback(() => {
      const row = next();
      return () => {
        if (row === undefined) back();
        else navigate(placeHref(links.ask(daemon, boardOf(row), row.id), place), { replace: true });
      };
    }, [next, back, navigate, links, place]);
    const ofRequest = useRequestWay(daemon);
    const openCard = useCallback(
      (id: string) => {
        const card = links.card(daemon, id);
        if (card !== undefined) navigate(card);
      },
      [navigate, links],
    );
    const choose = useCallback(
      (next: Place) => navigate(placeHref(links.agenda(daemon), next), { replace: true }),
      [navigate, links],
    );
    return (
      <AgendaClientContext.Provider value={runtime.client}>
        {itemOpened.host}
        {toRequests ? null : asked === null ? (
          <PlacesPage
            // Inside the page, never beside it: Sort quickly fills the screen, and what stands above its item takes from the item's height.
            banner={
              <>
                <AnsweredLine />
                <AgendaBannerSlot daemon={daemon} />
              </>
            }
            onOpen={open}
            onOpenCard={openCard}
            onPlace={choose}
            place={place}
            runtime={runtime}
          />
        ) : (
          <AskPage
            ask={asked}
            key={asked}
            ofRequest={ofRequest}
            onAnswering={onAnswering}
            onBack={back}
            runtime={runtime}
          />
        )}
      </AgendaClientContext.Provider>
    );
  };
}
