/**
 * The `agenda-topic` screen (`topic/:topic` under its machine): one topic's page (`features/agenda/topic-page.tsx`). The tab is the
 * address's `?tab=`; a malformed topic in the address is the Agenda list, not an empty page.
 */

import type { ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { TopicPage } from '../features/agenda/topic-page.tsx';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import type { TopicTabId } from '../lib/topic-model.ts';
import { useRouter } from '../shell.ts';

/** Writes the tab into the address without adding a history entry; a surface with no address does nothing. */
const writeTab = (tab: TopicTabId): void => {
  try {
    const url = new URL(globalThis.location.href);
    url.searchParams.set('tab', tab);
    globalThis.history.replaceState(globalThis.history.state, '', url);
  } catch {
    // no address to write to (a harness): the page keeps the tab itself
  }
};

/** The address's query: read again when Back or Forward moves it, so the page follows `?tab=` on the same mount. */
const subscribeSearch = (listener: () => void): (() => void) => {
  globalThis.addEventListener?.('popstate', listener);
  return () => globalThis.removeEventListener?.('popstate', listener);
};
const readSearch = (): string => globalThis.location?.search ?? '';

export function createAgendaTopicScreen(runtime: AgendaRuntime) {
  const daemon = runtime.connection.daemonId;
  return function AgendaTopicScreen({ params }: ScreenProps) {
    const { navigate } = useRouter();
    const links = useAgendaLinks();
    const search = useSyncExternalStore(subscribeSearch, readSearch, readSearch);
    const topic = AskIdSchema.safeParse(params.topic);
    const back = useCallback(() => navigate(links.agenda(daemon)), [navigate, links]);
    const goBack = useRef(back);
    goBack.current = back;
    useEffect(() => {
      if (!topic.success) goBack.current();
    }, [topic.success]);
    if (!topic.success) return null;
    const tab = new URLSearchParams(search).get('tab');
    return (
      <AgendaClientContext.Provider value={runtime.client}>
        <TopicPage onBack={back} onTab={writeTab} runtime={runtime} tab={tab} topic={topic.data} />
      </AgendaClientContext.Provider>
    );
  };
}
