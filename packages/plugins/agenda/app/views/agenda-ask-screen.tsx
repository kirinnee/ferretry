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
import { useRequestWay } from '../hooks/use-request-way.ts';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { chatOpenedFrom, searchForNext, useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { boardOf } from '../lib/ask-answer.ts';
import { AskIdSchema, askReference } from '@ferretry/core-asks/contract/v2';
import { placeFromSearch, placeHref } from '../lib/places.ts';
import { QuoteSource, topicAddress, useCloseOverlay, useOwnOverlayHead, useRouter } from '../shell.ts';

export function createAgendaAskScreen(runtime: AgendaRuntime, fleet?: AgendaFleet) {
  const daemon = runtime.connection.daemonId;
  return function AgendaAskScreen({ params }: ScreenProps) {
    const { navigate, back: stepBack, previousPath } = useRouter();
    const closeOverlay = useCloseOverlay();
    // The item page has its own head row and X; over a page the frame draws none beside it.
    useOwnOverlayHead();
    const links = useAgendaLinks();
    const itemOpened = useItemOpened({ daemon, client: runtime.client }, fleet);
    const ask = AskIdSchema.safeParse(params.ask);
    const ferret = params.ferret;
    const search = typeof window === 'undefined' ? '' : window.location.search;
    const chat = chatOpenedFrom(search, ferret);
    const back = useCallback(
      // Over a page (the Agenda is an overlay): one real step back when the list is the entry behind this one, else the overlay's own
      // steps taken out, so the way back never ADDS a step. Anywhere else: back to the ferret's chat, else the place it came from.
      () => {
        const list = placeHref(links.agenda(daemon), placeFromSearch(window.location.search));
        if (closeOverlay !== undefined) {
          if (previousPath === links.agenda(daemon)) stepBack(list);
          else closeOverlay();
          return;
        }
        stepBack(chat !== undefined ? links.chat(daemon, chat) : list);
      },
      [stepBack, previousPath, closeOverlay, links, chat],
    );
    const next = useNextItem(runtime, ask.success ? ask.data : '', chat ?? ferret);
    // Asked for at the press, before the answered item leaves the list; the address is replaced, so Back is the way out and not the last item.
    const onAnswering = useCallback(() => {
      const row = next();
      return () => {
        if (row === undefined) back();
        else navigate(`${links.ask(daemon, boardOf(row), row.id)}${searchForNext(search, ferret)}`, { replace: true });
      };
    }, [next, back, navigate, links, search, ferret]);
    const ofRequest = useRequestWay(daemon);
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
        <QuoteSource daemon={daemon} token={askReference(ask.data)}>
          <AskPage
            ask={ask.data}
            closeLabel={
              closeOverlay !== undefined
                ? previousPath === links.agenda(daemon)
                  ? 'Back to the agenda'
                  : 'Close'
                : chat !== undefined
                  ? 'Back to the chat'
                  : 'Back to the agenda'
            }
            key={ask.data}
            ofRequest={ofRequest}
            onAnswering={onAnswering}
            onTopic={topic =>
              navigate(topicAddress({ daemon, ferret: topic.from, topic: topic.id }), { replace: true })
            }
            onBack={back}
            runtime={runtime}
          />
        </QuoteSource>
      </AgendaClientContext.Provider>
    );
  };
}
