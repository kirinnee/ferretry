/** WHICH TABS a close menu row closes, and which of them need the one shared question. Pure: the tab facts go in, key lists come out. */
import { CHAT_TAB, type PhoneTab } from './ferret-workspace-model.ts';
import { statusOf } from './tab-glyphs.tsx';

export type CloseScope = 'others' | 'before' | 'after' | 'all';

/** The keys `scope` closes from tab `key`. Chat never closes, so it is in no list; it still has a place in the order. */
export function closeTargets(tabs: readonly PhoneTab[], key: string, scope: CloseScope): readonly string[] {
  const at = tabs.findIndex(tab => tab.key === key);
  // The tab the menu was opened on is gone (closed while the menu was open): there is no "left" or "right" of it.
  if (at < 0) return [];
  const keep = (tab: PhoneTab, index: number): boolean =>
    tab.key !== CHAT_TAB &&
    (scope === 'all' ||
      (scope === 'others' && tab.key !== key) ||
      (scope === 'before' && index < at) ||
      (scope === 'after' && index > at));
  return tabs.filter(keep).map(tab => tab.key);
}

/** A tab is worth a question when a ferret or a job is using it, it is working or waiting on the person, or it holds text a person typed and did not save; an ended one never is. */
const needsQuestion = (tab: PhoneTab): boolean => {
  if (tab.state === 'ended') return false;
  const status = statusOf(tab);
  return tab.inUse === true || status === 'working' || status === 'needs-you' || status === 'unsaved';
};

/** The tabs `keys` name, split into the ones the shared question names and the quiet rest, both in tab order. */
export function splitForQuestion(tabs: readonly PhoneTab[], keys: readonly string[]) {
  const chosen = tabs.filter(tab => keys.includes(tab.key));
  return { named: chosen.filter(needsQuestion), quiet: chosen.filter(tab => !needsQuestion(tab)) };
}
