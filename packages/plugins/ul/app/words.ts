import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import {
  type ShownKind,
  type ShownWord,
  UlEndpoints,
  type UlShown,
  type UlTerm,
  type UlWordsValue,
} from '../contract/index.ts';

const NONE: readonly UlTerm[] = [];
/** How many texts' words are remembered after their page closed, so a page opened again shows them at once. */
const REMEMBERED = 50;
/** A page that comes back (the tab shown again, the app back on the screen) reads its words again, not more often than this. */
const COMING_BACK_AFTER_MS = 5_000;

const FROM: Readonly<Record<ShownWord['from'], string>> = {
  item: 'From this item',
  topic: 'From the topic',
  project: 'From the project',
};

/** What a page shows, as the route names it: the one id it names. `undefined`: it names none, and nothing is read. */
export const subjectOf = (shown: UlShown): { readonly kind: ShownKind; readonly id: string } | undefined => {
  for (const kind of ['item', 'topic', 'task', 'ferret'] as const) {
    const id = shown[kind];
    if (id !== undefined && id !== '') return { kind, id };
  }
  return undefined;
};

const termOf = ({ term, aliases, meaning, from }: ShownWord): UlTerm => ({
  term,
  ...(aliases === undefined || aliases.length === 0 ? {} : { aliases }),
  meaning,
  from: FROM[from],
});

interface Held {
  words: readonly UlTerm[];
  /** The stamp the last read was made for. */
  stamp: string | undefined;
  /** A read is on its way: one at a time per text. */
  reading: boolean;
  readonly watching: Set<() => void>;
  /** The page asked again while a read was on its way. */
  again: boolean;
}

/**
 * The words of one machine, read ONCE per open text: when its page opens, when its stamp moves (an item rewritten), and when the page comes
 * back to the screen. The daemon has no live event for them; a word set while the page stands open appears at the next of those.
 * The same words are the same list (nothing is drawn again for them); a read that fails leaves the words read before, or none.
 */
export function ulWords(
  client: PluginClient,
  around: {
    /** Calls `again` when the page is shown again; returns the way to stop. Absent: the browser's own (tab visible, window focused). */
    readonly comingBack?: (again: () => void) => () => void;
    readonly now?: () => number;
  } = {},
): UlWordsValue {
  const api = endpointsClient(UlEndpoints, client);
  const held = new Map<string, Held>();

  const read = async (key: string, kind: ShownKind, id: string, entry: Held): Promise<void> => {
    if (entry.reading) {
      entry.again = true;
      return;
    }
    entry.reading = true;
    try {
      const { words } = await api.words({ params: { kind, id } });
      const next = words.map(termOf);
      if (held.get(key) === entry && JSON.stringify(next) !== JSON.stringify(entry.words)) {
        entry.words = next.length === 0 ? NONE : next;
        for (const changed of entry.watching) changed();
      }
    } catch {
      // The text stays as it is: with the words read before, or plain.
    } finally {
      entry.reading = false;
      if (entry.again && entry.watching.size > 0) {
        entry.again = false;
        void read(key, kind, id, entry);
      }
    }
  };

  let leaving: (() => void) | undefined;
  const watchComing = (): void => {
    if (leaving !== undefined) return;
    const clock = around.now ?? Date.now;
    let last = clock();
    leaving = (around.comingBack ?? whenShownAgain)(() => {
      const now = clock();
      if (now - last < COMING_BACK_AFTER_MS) return;
      last = now;
      for (const [key, entry] of held) {
        if (entry.watching.size === 0) continue;
        const slash = key.indexOf('/');
        void read(key, key.slice(0, slash) as ShownKind, key.slice(slash + 1), entry);
      }
    });
  };
  const stopComing = (): void => {
    if ([...held.values()].some(entry => entry.watching.size > 0)) return;
    leaving?.();
    leaving = undefined;
  };

  return {
    read: shown => {
      const subject = subjectOf(shown);
      return subject === undefined ? NONE : (held.get(`${subject.kind}/${subject.id}`)?.words ?? NONE);
    },
    watch: (shown, changed) => {
      const subject = subjectOf(shown);
      if (subject === undefined) return () => undefined;
      const key = `${subject.kind}/${subject.id}`;
      const entry: Held = held.get(key) ?? {
        words: NONE,
        stamp: undefined,
        reading: false,
        again: false,
        watching: new Set(),
      };
      const first = entry.watching.size === 0;
      // Most recently used last, so the oldest unused text is the one forgotten.
      held.delete(key);
      held.set(key, entry);
      entry.watching.add(changed);
      watchComing();
      if (first || entry.stamp !== shown.stamp) {
        entry.stamp = shown.stamp;
        void read(key, subject.kind, subject.id, entry);
      }
      return () => {
        entry.watching.delete(changed);
        stopComing();
        for (const [name, each] of held) {
          if (held.size <= REMEMBERED) break;
          if (each.watching.size === 0) held.delete(name);
        }
      };
    },
  };
}

/** The page shown again: the tab becomes visible, the window is focused. Outside a browser: never. */
const whenShownAgain = (again: () => void): (() => void) => {
  if (typeof document === 'undefined') return () => undefined;
  const onVisible = (): void => {
    if (document.visibilityState === 'visible') again();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', again);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', again);
  };
};
