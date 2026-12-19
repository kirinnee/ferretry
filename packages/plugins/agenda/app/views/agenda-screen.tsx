/**
 * The `agenda` screen: this machine's asks in one list of three groups (G1). The page itself is this half's; the runtime (the
 * client, the ask store, the answers) is the half's one, shared with every view; the open ask's conversation is Conversation's
 * panel in the `agenda.conversation` slot. A push that opens `/agenda?ask=A3` shows that ask's own page.
 */

import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback } from 'react';
import { AgendaBannerSlot } from '../features/agenda/agenda-banner-slot.tsx';
import { AskListPage } from '../features/agenda/ask-list-page.tsx';
import { AskPage } from '../features/agenda/ask-page.tsx';
import { useItemOpened } from '../hooks/use-item-opened.tsx';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { askFromSearch } from '../lib/ask-link.ts';
import { useRouter } from '../shell.ts';

export function createAgendaScreen(runtime: AgendaRuntime, fleet?: AgendaFleet) {
  const daemon = runtime.connection.daemonId;
  return function AgendaScreen(_props: ScreenProps) {
    const { navigate } = useRouter();
    const links = useAgendaLinks();
    const itemOpened = useItemOpened({ daemon, client: runtime.client }, fleet);
    const asked = askFromSearch(typeof window === 'undefined' ? '' : window.location.search);
    const back = useCallback(() => navigate(links.agenda(daemon), { replace: true }), [navigate, links]);
    const open = useCallback(
      (row: { readonly id: string }, ferret: string) => {
        itemOpened.onOpened(daemon, ferret, row.id);
        navigate(links.ask(daemon, ferret, row.id));
      },
      [navigate, links, itemOpened],
    );
    return (
      <AgendaClientContext.Provider value={runtime.client}>
        {itemOpened.host}
        {asked === null ? (
          <AskListPage banner={<AgendaBannerSlot daemon={daemon} />} onOpen={open} runtime={runtime} />
        ) : (
          <AskPage ask={asked} onBack={back} runtime={runtime} />
        )}
      </AgendaClientContext.Provider>
    );
  };
}
