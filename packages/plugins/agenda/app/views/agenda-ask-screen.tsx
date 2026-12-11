/**
 * The `agenda-ask` screen (`agenda/:ferret/:ask` under its machine): where a buzz lands. It is one ask's own page: the ask with
 * its answer buttons at the top, the ferret's conversation under it (Conversation's panel in the `agenda.conversation` slot),
 * and the Agenda list when it is closed.
 */

import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef } from 'react';
import { AskPage } from '../features/agenda/ask-page.tsx';
import { useItemOpened } from '../hooks/use-item-opened.tsx';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import type { AgendaFleet } from '../lib/agenda-fleet.ts';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { useRouter } from '../shell.ts';

export function createAgendaAskScreen(runtime: AgendaRuntime, fleet?: AgendaFleet) {
  const daemon = runtime.connection.daemonId;
  return function AgendaAskScreen({ params }: ScreenProps) {
    const { navigate } = useRouter();
    const links = useAgendaLinks();
    const itemOpened = useItemOpened({ daemon, client: runtime.client }, fleet);
    const ask = AskIdSchema.safeParse(params.ask);
    const ferret = params.ferret;
    const back = useCallback(() => navigate(links.agenda(daemon)), [navigate, links]);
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
        <AskPage ask={ask.data} onBack={back} runtime={runtime} />
      </AgendaClientContext.Provider>
    );
  };
}
