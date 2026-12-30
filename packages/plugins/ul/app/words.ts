import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import {
  type ShownKind,
  type ShownWord,
  UlEndpoints,
  UlWordsChanged,
  type UlShown,
  type UlTerm,
  type UlWordsValue,
} from '../contract/index.ts';

const NONE: readonly UlTerm[] = [];
/** How many texts' words are remembered after their page closed, so a page opened again shows them at once. */
const REMEMBERED = 50;
/** A page that comes back (the tab shown again, the app back on the screen) reads its words again, not more often than this. */
const COMING_BACK_AFTER_MS = 5_000;
/** A read that failed is tried again after each of these waits while somebody still watches the text, then it rests until the next look. */
const RETRY_AFTER_MS = [1_000, 4_000, 15_000] as const;
/** The answers that will not change by waiting: the text is not this caller's to read. */
const NEVER_AGAIN = new Set([403]);

const FROM: Readonly<Record<ShownWord['from'], string>> = {
  item: 'From this item',
  topic: 'From the topic',
  project: 'From the project',
};

/** What a page shows, as the route names it: the one id it names. `undefined`: it names none, and nothing is read. */
const subjectOf = (shown: UlShown): { readonly kind: ShownKind; readonly id: string } | undefined => {
  for (const kind of ['item', 'topic', 'task', 'ferret'] as const) {
    const id = shown[kind];
    if (id !== undefined && id !== '') return { kind, id };
  }
  return undefined;
};

/** The most letters of a part's name that stand under a meaning. */
const SPACE_LETTERS = 100;

/**
 * A part's name as ONE plain line: format characters (a right-to-left override, a zero-width space) are dropped, every run of blanks, line
 * breaks and control characters is one space, and it is trimmed and cut at SPACE_LETTERS whole letters (never in the middle of a pair; the contract already holds a name to that). It is only ever a string given
 * to the engine as the line under a meaning, never Markdown, never a link: what the file names is what the reader sees, letter for letter.
 */
const spaceLine = (space: string): string =>
  Array.from(
    space
      .replace(/\p{Cf}+/gu, '')
      .replace(/[\s\p{Cc}]+/gu, ' ')
      .trim(),
  )
    .slice(0, SPACE_LETTERS)
    .join('');

/** The line under a meaning: where the word comes from; a word of a part of the project says the part ("From Orders"). A name that is nothing after that says what an old answer says. */
const fromOf = ({ from, space }: ShownWord): string => {
  const line = space === undefined ? '' : spaceLine(space);
  return line === '' ? FROM[from] : `From ${line}`;
};

const termOf = (word: ShownWord): UlTerm => ({
  term: word.term,
  ...(word.aliases === undefined || word.aliases.length === 0 ? {} : { aliases: word.aliases }),
  meaning: word.meaning,
  from: fromOf(word),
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
  /** How many reads in a row have failed since the last look or the last good answer. */
  failures: number;
  /** Gives up the retry that is waiting, if one is. */
  cancelRetry: (() => void) | undefined;
}

/**
 * The words of one machine, read ONCE per open text: when its page opens, when its stamp moves (an item rewritten), when the daemon says words
 * were written (`UlWordsChanged`: the named item is read again, and for a topic every open text, since its words stand behind the item's) and
 * when the page comes back to the screen.
 * The same words are the same list (nothing is drawn again for them); a read that fails leaves the words read before, or none.
 */
export function ulWords(
  client: PluginClient,
  around: {
    /** Calls `again` when the page is shown again; returns the way to stop. Absent: the browser's own (tab visible, window focused). */
    readonly comingBack?: (again: () => void) => () => void;
    readonly now?: () => number;
    /** Calls `run` after `ms`; returns the way to give it up. Absent: the browser's timer. */
    readonly after?: (ms: number, run: () => void) => () => void;
  } = {},
): UlWordsValue {
  const api = endpointsClient(UlEndpoints, client);
  const held = new Map<string, Held>();

  const after =
    around.after ??
    ((ms: number, run: () => void): (() => void) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });

  /** `retry`: this read is the one a failure waited for; every other read is a new look and starts the count again. */
  const read = async (key: string, kind: ShownKind, id: string, entry: Held, retry = false): Promise<void> => {
    if (!retry) {
      entry.failures = 0;
      entry.cancelRetry?.();
      entry.cancelRetry = undefined;
    }
    if (entry.reading) {
      entry.again = true;
      return;
    }
    entry.reading = true;
    try {
      const { words } = await api.words({ params: { kind, id } });
      entry.failures = 0;
      const next = words.map(termOf);
      if (held.get(key) === entry && JSON.stringify(next) !== JSON.stringify(entry.words)) {
        entry.words = next.length === 0 ? NONE : next;
        for (const changed of entry.watching) changed();
      }
    } catch (error) {
      // The text stays as it is, with the words read before or plain, and the read is tried again a little later: a daemon that is still
      // starting answers late or wrongly once. An answer that waiting cannot change (not this caller's to read) rests at once.
      const status = (error as { readonly status?: unknown } | undefined)?.status;
      const wait = RETRY_AFTER_MS[entry.failures];
      if (wait !== undefined && !(typeof status === 'number' && NEVER_AGAIN.has(status)) && entry.watching.size > 0) {
        entry.failures += 1;
        entry.cancelRetry = after(wait, () => {
          entry.cancelRetry = undefined;
          if (held.get(key) === entry && entry.watching.size > 0) void read(key, kind, id, entry, true);
        });
      }
    } finally {
      entry.reading = false;
      if (entry.again && entry.watching.size > 0) {
        entry.again = false;
        void read(key, kind, id, entry);
      }
    }
  };

  /** Reads again the open texts `wanted` names (by their key). */
  const readAgain = (wanted: (key: string) => boolean): void => {
    for (const [key, entry] of held) {
      if (entry.watching.size === 0 || !wanted(key)) continue;
      const slash = key.indexOf('/');
      void read(key, key.slice(0, slash) as ShownKind, key.slice(slash + 1), entry);
    }
  };

  let leaving: (() => void) | undefined;
  let hearing: (() => void) | undefined;
  const startWatching = (): void => {
    if (leaving !== undefined) return;
    const clock = around.now ?? Date.now;
    let last = clock();
    leaving = (around.comingBack ?? whenShownAgain)(() => {
      const now = clock();
      if (now - last < COMING_BACK_AFTER_MS) return;
      last = now;
      readAgain(() => true);
    });
    // A write that landed: an item's words only concern the text that shows that item; a topic's (or a project's) stand behind many.
    hearing = client.subscribe(UlWordsChanged, ({ kind, id }) =>
      readAgain(key => kind !== 'item' || key === `item/${id}`),
    );
  };
  const stopWatching = (): void => {
    if ([...held.values()].some(entry => entry.watching.size > 0)) return;
    leaving?.();
    hearing?.();
    leaving = undefined;
    hearing = undefined;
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
        failures: 0,
        cancelRetry: undefined,
        watching: new Set(),
      };
      const first = entry.watching.size === 0;
      // Most recently used last, so the oldest unused text is the one forgotten.
      held.delete(key);
      held.set(key, entry);
      entry.watching.add(changed);
      startWatching();
      if (first || entry.stamp !== shown.stamp) {
        entry.stamp = shown.stamp;
        void read(key, subject.kind, subject.id, entry);
      }
      return () => {
        entry.watching.delete(changed);
        if (entry.watching.size === 0) {
          entry.cancelRetry?.();
          entry.cancelRetry = undefined;
        }
        stopWatching();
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
