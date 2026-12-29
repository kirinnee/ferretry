import { createContext, type ReactNode, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import { useAddressesStay } from '../links/own-pages.tsx';
import { useAppHook } from '../shell/app-hooks.ts';
import { useViewPlace } from '../shell/view-place.tsx';
import type { ProseTerm } from './prose-view.tsx';

/**
 * THE ONE DOOR THROUGH WHICH A PLUGIN EXPLAINS THE WORDS OF A TEXT. A page only says WHAT it shows (`ShownTextProvider`: this item, this topic,
 * this task, this ferret's chat); whoever keeps words gives the app hook {@link PROSE_WORDS_HOOK}, and every text under the page is drawn with
 * what it answers. Nobody there, a page that says nothing, or a text that may not take them: no read is made and the text is drawn exactly as
 * it was. No page, no plugin and no core package names the plugin that keeps the words; this door is all that knows the hook's name.
 *
 * THE PAGE READS ONCE, NOT EVERY TEXT: the provider asks the hook, keeps the answer in one value, and a text only reads that value (a chat of a
 * thousand rows asks once, and a row is drawn again only when the words changed).
 */
export const PROSE_WORDS_HOOK = 'ul.words' as const;

/**
 * What the texts below show, by their ids on this machine. A page names ONE of the four; the words that hold for it (its topic's, its
 * project's) are added by whoever keeps them.
 */
export interface ShownText {
  readonly item?: string;
  readonly topic?: string;
  readonly task?: string;
  /** A ferret's chat, by the ferret's id. */
  readonly ferret?: string;
  /** Moves when the text was rewritten, so its words are read again. */
  readonly stamp?: string;
}

/** What the plugin that keeps the words gives. `read` answers the SAME list while nothing changed. */
export interface ProseWords {
  read(shown: ShownText): readonly ProseTerm[];
  /** Starts reading what is shown (once per open text) and calls `changed` when the list moved. Returns the way to stop. */
  watch(shown: ShownText, changed: () => void): () => void;
}

const NONE: readonly ProseTerm[] = [];
const WordsContext = createContext<readonly ProseTerm[]>(NONE);

const wordsIn = (provided: unknown): ProseWords | undefined => {
  const words = provided as Partial<ProseWords> | null | undefined;
  return typeof words?.read === 'function' && typeof words.watch === 'function' ? (words as ProseWords) : undefined;
};

const shownOf = ({
  item,
  topic,
  task,
  ferret,
  stamp,
}: { readonly [K in keyof ShownText]?: string | undefined }): ShownText | undefined =>
  [item, topic, task, ferret].every(id => id === undefined || id === '')
    ? undefined
    : {
        ...(item === undefined ? {} : { item }),
        ...(topic === undefined ? {} : { topic }),
        ...(task === undefined ? {} : { task }),
        ...(ferret === undefined ? {} : { ferret }),
        ...(stamp === undefined ? {} : { stamp }),
      };

/**
 * Says what the texts below show and reads their words ONCE. `undefined` says nothing: the texts below take no words, also when a page
 * above said something (the meaning of a word is never explained again inside its own tip).
 */
export function ShownTextProvider({
  shown,
  children,
}: {
  readonly shown: ShownText | undefined;
  readonly children: ReactNode;
}) {
  const { item, topic, task, ferret, stamp } = shown ?? {};
  const value = useMemo(() => shownOf({ item, topic, task, ferret, stamp }), [item, topic, task, ferret, stamp]);
  const daemon = useViewPlace()?.daemon;
  // No machine, nothing shown: the hook is not even asked for (`useAppHook` reads nothing for an undefined daemon).
  const provided = wordsIn(useAppHook(value === undefined ? undefined : daemon, PROSE_WORDS_HOOK));
  const watch = useCallback(
    (changed: () => void) =>
      provided === undefined || value === undefined ? () => undefined : provided.watch(value, changed),
    [provided, value],
  );
  const read = useCallback(
    () => (provided === undefined || value === undefined ? NONE : provided.read(value)),
    [provided, value],
  );
  const given = useSyncExternalStore(watch, read, read);
  return <WordsContext.Provider value={given}>{children}</WordsContext.Provider>;
}

const nameKey = (name: string): string => name.trim().toLowerCase();

/** Both lists as one, each name once in any case: a word whose name is taken goes, another name that is taken goes alone. */
export const joinedWords = (own: readonly ProseTerm[], given: readonly ProseTerm[]): readonly ProseTerm[] => {
  const taken = new Set(own.flatMap(word => [word.term, ...(word.aliases ?? [])]).map(nameKey));
  const take = (name: string): boolean => !taken.has(nameKey(name)) && taken.add(nameKey(name)) !== undefined;
  const more = given.filter(word => take(word.term));
  return [
    ...own,
    ...more.map(word => (word.aliases === undefined ? word : { ...word, aliases: word.aliases.filter(take) })),
  ];
};

/**
 * The words to explain in a text drawn here: `own` (the ones its page hands it, a task's) first, then the ones that hold for what is shown;
 * a name that both hold is the page's. With no words given, `own` itself (the same list, so nothing is read again for nothing); the list
 * is the same object until a word changes.
 *
 * NEVER WHERE FERRETRY ITSELF ASKS FOR A YES (`AddressesStay`: a program item, a card that decides, an approved text): a ferret can write a word
 * on an item it stands behind, or into a file of the project, and so tell the owner that one thing means another at the very place that must be
 * read as it is written. There only the page's own list is given, as it always was.
 */
export function useShownWords(own?: readonly ProseTerm[]): readonly ProseTerm[] | undefined {
  const given = useContext(WordsContext);
  const asWritten = useAddressesStay();
  return useMemo(
    () => (asWritten || given.length === 0 ? own : joinedWords(own ?? [], given)),
    [own, given, asWritten],
  );
}
