/**
 * The `agenda-ask` screen (`agenda/:ferret/:ask` under its machine): one ask over its ferret's real composer (`ask-page.tsx`). Its X goes
 * back to where it was opened: the ferret's chat (`?from=chat`, the agenda line and the ferret's Agenda tab), else the Agenda list. A
 * press goes on to the next item that needs the owner, in the same frame, and back to that same place when there is none. From a ferret's chat Skip goes on
 * too, and the chat says that this was the last one (`features/agenda/ferret-end.tsx`).
 */

import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef } from 'react';
import { AskStepsContext } from '../features/agenda/ask-steps.tsx';
import { AskPage } from '../features/agenda/ask-page.tsx';
import { useItemOpened } from '../hooks/use-item-opened.tsx';
import { useItemSteps } from '../hooks/use-item-steps.ts';
import { EVERY_FERRET, onwardTo, useNextItem } from '../hooks/use-next-item.ts';
import { useRequestWay } from '../hooks/use-request-way.ts';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { chatOpenedFrom, searchForNext, useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { closedItems } from '../lib/closed-items.ts';
import { ferretPass } from '../lib/ferret-pass.ts';
import type { AskRow } from '../../contract/index.ts';
import { boardOf } from '../lib/ask-answer.ts';
import { AskIdSchema, askReference } from '@ferretry/core-asks/contract/v2';
import { placeFromSearch, placeHref } from '../lib/places.ts';
import { takeFullEntryOut } from '../features/agenda/item/full-entry.ts';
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
      // Full screen's own history step (an answer given in it) is taken out first: one way out is one way out.
      () =>
        takeFullEntryOut(() => {
          const list = placeHref(links.agenda(daemon), placeFromSearch(window.location.search));
          if (closeOverlay !== undefined) {
            if (previousPath === links.agenda(daemon)) stepBack(list);
            else closeOverlay();
            return;
          }
          stepBack(chat !== undefined ? links.chat(daemon, chat) : list);
        }),
      [stepBack, previousPath, closeOverlay, links, chat],
    );
    // Opened over a chat or another page, not from the Inbox: the list is this ferret's own.
    const ofFerret = chat ?? (closeOverlay !== undefined && previousPath !== links.agenda(daemon) ? ferret : undefined);
    // And when that page is the ferret's own chat, the way through its items has an end there. Over any other page nothing could say it.
    const pass =
      ofFerret !== undefined && (chat !== undefined || previousPath === links.chat(daemon, ofFerret))
        ? `${daemon}/${ofFerret}`
        : undefined;
    const skipped = useCallback(() => ferretPass.skippedOf(pass ?? ''), [pass]);
    const next = useNextItem(runtime, ask.success ? ask.data : '', ofFerret ?? EVERY_FERRET, skipped);
    /** Another item in place of this one: the address is replaced, so Back is the way out and not the last item. */
    const goTo = useCallback(
      (row: AskRow) =>
        takeFullEntryOut(() =>
          navigate(`${links.ask(daemon, boardOf(row), row.id)}${searchForNext(search, ferret)}`, { replace: true }),
        ),
      [navigate, links, search, ferret],
    );
    const steps = useItemSteps(runtime, ask.success ? ask.data : '', ofFerret, goTo);
    // Asked for at the press, before the answered item leaves the list.
    const onAnswering = useCallback(() => {
      const row = next();
      return onwardTo(row, () => {
        if (row !== undefined) goTo(row);
        else {
          if (pass !== undefined) ferretPass.end(pass);
          back();
        }
      });
    }, [next, back, goTo, pass]);
    const id = ask.success ? ask.data : undefined;
    const skip = (): void => {
      if (pass === undefined || id === undefined) return;
      ferretPass.skip(pass, id);
      // Skipped is not closed: it comes again when he opens the ferret anew.
      closedItems.forget(daemon, id);
      onAnswering()();
    };
    useEffect(() => {
      if (pass !== undefined && id !== undefined) ferretPass.at(pass, id);
    }, [pass, id]);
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
          <AskStepsContext.Provider value={steps}>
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
              fromItsChat={ferret !== undefined && (chat === ferret || previousPath === links.chat(daemon, ferret))}
              key={ask.data}
              ofRequest={ofRequest}
              onAnswering={onAnswering}
              onItem={goTo}
              onSkip={pass === undefined ? undefined : skip}
              onTopic={topic =>
                navigate(topicAddress({ daemon, ferret: topic.from, topic: topic.id }), { replace: true })
              }
              onBack={back}
              runtime={runtime}
            />
          </AskStepsContext.Provider>
        </QuoteSource>
      </AgendaClientContext.Provider>
    );
  };
}
