/**
 * The `topic` screen (`topic/:topic` under its machine): one topic's page (`features/topic-page.tsx`). The tab is the address's `?tab=`;
 * a malformed topic in the address is the list it was opened from, not an empty page.
 */

import type { PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { TopicPage } from '../features/topic-page.tsx';
import { topicRuntime } from '../lib/topic-runtime.ts';
import { daemonHomeHref, usePluginOff, useRouter, useScreenHref } from '../shell.ts';

/** The history entry the list of pages added, so "All pages" can go BACK to it instead of adding a second. */
const FROM_LIST = 'fyTopicFromList';
/** Said on the window after each write of the address: a write fires no event of its own, and the screen reads the address through one. */
const WRITTEN = 'fy-topic-tab-written';

const stateOf = (): Record<string, unknown> => {
  const state: unknown = globalThis.history.state;
  return typeof state === 'object' && state !== null ? { ...(state as Record<string, unknown>) } : {};
};

/**
 * Writes the tab into the address (a surface with no address does nothing). A tab replaces the entry, so Back leaves the topic as it
 * always did, with ONE exception that is the phone's list of pages: opening a page FROM the list adds one entry (Back goes to the list),
 * moving from page to page replaces it, and "All pages" goes back to the list's entry rather than adding a second one. A page opened
 * straight by a link has no list entry behind it: "All pages" then shows the list in its place and Back leaves.
 */
const writeTab = (tab: string): void => {
  try {
    const url = new URL(globalThis.location.href);
    const before = url.searchParams.get('tab');
    const state = stateOf();
    const toPage = tab.startsWith('page:');
    if (before === 'pages' && toPage) {
      url.searchParams.set('tab', tab);
      globalThis.history.pushState({ ...state, [FROM_LIST]: true }, '', url);
      globalThis.dispatchEvent(new Event(WRITTEN));
      return;
    }
    if (tab === 'pages' && state[FROM_LIST] === true) {
      globalThis.history.back();
      return;
    }
    url.searchParams.set('tab', tab);
    globalThis.history.replaceState(state, '', url);
    globalThis.dispatchEvent(new Event(WRITTEN));
  } catch {
    // no address to write to (a harness): the page keeps the tab itself
  }
};

/** The address's query: read again when Back or Forward moves it, so the page follows `?tab=` on the same mount. */
const subscribeSearch = (listener: () => void): (() => void) => {
  globalThis.addEventListener?.('popstate', listener);
  globalThis.addEventListener?.(WRITTEN, listener);
  return () => {
    globalThis.removeEventListener?.('popstate', listener);
    globalThis.removeEventListener?.(WRITTEN, listener);
  };
};
const readSearch = (): string => globalThis.location?.search ?? '';

export function createTopicScreen(client: PluginClient) {
  const runtime = topicRuntime(client);
  const { daemon } = runtime;
  return function TopicScreen({ params }: ScreenProps) {
    const { navigate } = useRouter();
    const href = useScreenHref();
    const search = useSyncExternalStore(subscribeSearch, readSearch, readSearch);
    const topic = AskIdSchema.safeParse(params.topic);
    // Back is the Agenda, whose Topics tab a topic is opened from; where the Agenda is off it is this plugin's own list.
    const agendaOff = usePluginOff(daemon, 'agenda');
    const back = useCallback(
      () =>
        navigate(
          (agendaOff ? undefined : href(daemon, 'agenda', 'agenda')) ??
            href(daemon, 'topics', 'topics') ??
            daemonHomeHref(daemon),
        ),
      [navigate, href, agendaOff],
    );
    const goBack = useRef(back);
    goBack.current = back;
    useEffect(() => {
      if (!topic.success) goBack.current();
    }, [topic.success]);
    if (!topic.success) return null;
    const tab = new URLSearchParams(search).get('tab');
    return <TopicPage onBack={back} onTab={writeTab} runtime={runtime} tab={tab} topic={topic.data} />;
  };
}
