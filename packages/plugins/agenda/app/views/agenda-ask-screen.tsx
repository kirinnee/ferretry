/**
 * The `agenda-ask` screen (`agenda/:ferret/:ask` under its machine): one ask over its ferret's real composer (`ask-page.tsx`). Its X goes
 * back to where it was opened: the ferret's chat (`?from=chat`, the agenda line and the ferret's Agenda tab), else the Agenda list. A
 * press goes on to the next item that needs the owner, in the same frame, and back to that same place when there is none.
 */

import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef } from 'react';
import { AskPage } from '../features/agenda/ask-page.tsx';
import { useItemOpened } from '../hooks/use-item-opened.tsx';
import { useNextItem } from '../hooks/use-next-item.ts';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { chatOpenedFrom, searchForNext, useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { boardOf } from '../lib/ask-answer.ts';
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { placeFromSearch, placeHref } from '../lib/places.ts';
import { useRouter } from '../shell.ts';

export function createAgendaAskScreen(runtime: AgendaRuntime, fleet?: AgendaFleet) {
  const daemon = runtime.connection.daemonId;
  return function AgendaAskScreen({ params }: ScreenProps) {
    const { navigate, back: stepBack } = useRouter();
    const links = useAgendaLinks();
    const itemOpened = useItemOpened({ daemon, client: runtime.client }, fleet);
    const ask = AskIdSchema.safeParse(params.ask);
    const ferret = params.ferret;
    const search = typeof window === 'undefined' ? '' : window.location.search;
    const chat = chatOpenedFrom(search, ferret);
    const back = useCallback(
      // Back to where it was opened: its ferret's chat, else the place of the Agenda it came from (Inbox, Requests, Topics). A real step
      // back when that is the page before this one, so the browser's Back never opens the answered item again.
      () =>
        stepBack(
          chat !== undefined
            ? links.chat(daemon, chat)
            : placeHref(links.agenda(daemon), placeFromSearch(window.location.search)),
        ),
      [stepBack, links, chat],
    );
    const next = useNextItem(runtime, ask.success ? ask.data : '', placeFromSearch(search));
    // Asked for at the press, before the answered item leaves the list; the address is replaced, so Back is the way out and not the last item.
    const onAnswering = useCallback(() => {
      const row = next();
      return () => {
        if (row === undefined) back();
        else navigate(`${links.ask(daemon, boardOf(row), row.id)}${searchForNext(search, ferret)}`, { replace: true });
      };
    }, [next, back, navigate, links, search, ferret]);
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
          closeLabel={chat !== undefined ? 'Back to the chat' : 'Back to the agenda'}
          key={ask.data}
          onAnswering={onAnswering}
          onBack={back}
          runtime={runtime}
        />
      </AgendaClientContext.Provider>
    );
  };
}
