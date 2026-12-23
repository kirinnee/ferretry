/**
 * The `agenda-ask` screen (`agenda/:ferret/:ask` under its machine): one ask over its ferret's real composer (`ask-page.tsx`). Its X goes
 * back to where it was opened: the ferret's chat (`?from=chat`, the agenda line and the ferret's Agenda tab), else the Agenda list.
 */

import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef } from 'react';
import { AskPage } from '../features/agenda/ask-page.tsx';
import { useItemOpened } from '../hooks/use-item-opened.tsx';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { openedFromChat, useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { placeFromSearch, placeHref } from '../lib/places.ts';
import { useRouter } from '../shell.ts';

export function createAgendaAskScreen(runtime: AgendaRuntime, fleet?: AgendaFleet) {
  const daemon = runtime.connection.daemonId;
  return function AgendaAskScreen({ params }: ScreenProps) {
    const { navigate } = useRouter();
    const links = useAgendaLinks();
    const itemOpened = useItemOpened({ daemon, client: runtime.client }, fleet);
    const ask = AskIdSchema.safeParse(params.ask);
    const ferret = params.ferret;
    const inChat = ferret !== undefined && typeof window !== 'undefined' && openedFromChat(window.location.search);
    const back = useCallback(
      // Back to where it was opened: its ferret's chat, else the place of the Agenda it came from (Inbox, Requests, Topics).
      () =>
        navigate(
          inChat
            ? links.chat(daemon, ferret)
            : placeHref(links.agenda(daemon), placeFromSearch(window.location.search)),
        ),
      [navigate, links, inChat, ferret],
    );
    // Told on the ask's machine (the owner opened it): its buzz comes down on every device.
    // biome-ignore lint/correctness/useExhaustiveDependencies: told once per ask opened
    useEffect(() => {
      if (ask.success && ferret !== undefined) itemOpened.onOpened(daemon, ferret, ask.data);
    }, [ask.success ? ask.data : '', ferret]);
    // A malformed ask in the address is the Agenda list, not an empty page. Keyed on the address alone: `back` is a new
    // function whenever the shell's links are, and an effect keyed on it would navigate again on every render.
    const goBack = useRef(back);
    goBack.current = back;
    useEffect(() => {
      if (!ask.success) goBack.current();
    }, [ask.success]);
    if (!ask.success) return null;
    return (
      <AgendaClientContext.Provider value={runtime.client}>
        {itemOpened.host}
        {/* One page per ask: what was pressed or typed on one never stands on the next. */}
        <AskPage
          ask={ask.data}
          closeLabel={inChat ? 'Back to the chat' : 'Back to the agenda'}
          key={ask.data}
          // A chat cannot say what was sent: the page stays there and says it itself.
          leaves={!inChat}
          onBack={back}
          runtime={runtime}
        />
      </AgendaClientContext.Provider>
    );
  };
}
