/**
 * The `agenda` screen: this machine's three places (Inbox, Topics, Log), the place in the address (`?place=`). An old `?place=requests` link leads to the core Requests page. The page
 * itself is this half's; the runtime (the client, the ask store, the answers) is the half's one, shared with every view; the open
 * ask's conversation is Conversation's panel in the `agenda.conversation` slot. A push that opens `/agenda?ask=A3` shows that
 * ask's own page.
 */

import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { AgendaBannerSlot } from '../features/agenda/agenda-banner-slot.tsx';
import { AskPage } from '../features/agenda/ask-page.tsx';
import { PlacesPage } from '../features/places/places-page.tsx';
import { useItemOpened } from '../hooks/use-item-opened.tsx';
import { answeredNotice } from '../lib/answered-notice.ts';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { askFromSearch } from '../lib/ask-link.ts';
import { type Place, placeFromSearch, placeHref } from '../lib/places.ts';
import { useRouter } from '../shell.ts';

export function createAgendaScreen(runtime: AgendaRuntime, fleet?: AgendaFleet) {
  const daemon = runtime.connection.daemonId;
  return function AgendaScreen(_props: ScreenProps) {
    const { navigate } = useRouter();
    const links = useAgendaLinks();
    const itemOpened = useItemOpened({ daemon, client: runtime.client }, fleet);
    const answered = useSyncExternalStore(answeredNotice.subscribe, answeredNotice.snapshot, answeredNotice.snapshot);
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
        {asked === null && answered !== null ? (
          <p className="fy-ask-page__sent" data-agenda-answered="" role="status">
            {answered}
          </p>
        ) : null}
        {toRequests ? null : asked === null ? (
          <PlacesPage
            banner={<AgendaBannerSlot daemon={daemon} />}
            onOpen={open}
            onOpenCard={openCard}
            onPlace={choose}
            place={place}
            runtime={runtime}
          />
        ) : (
          <AskPage ask={asked} key={asked} onBack={back} runtime={runtime} />
        )}
      </AgendaClientContext.Provider>
    );
  };
}
