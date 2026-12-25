import { createContext, type ReactNode, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import { useAppHook } from '../shell/app-hooks.ts';
import { useViewPlace } from '../shell/view-place.tsx';
import type { ProseTerm } from './prose-view.tsx';

/**
 * THE ONE DOOR THROUGH WHICH A PLUGIN EXPLAINS THE WORDS OF A TEXT. A page only says WHAT it shows (`ShownTextProvider`: this item, this
 * topic); whoever keeps words gives the app hook {@link PROSE_WORDS_HOOK}, and every text under the page asks it. Nobody there, or a page
 * that says nothing: no read is made and the text is drawn exactly as it was.
 */
export const PROSE_WORDS_HOOK = 'prose.words' as const;

/** What a text belongs to, by its ids on this machine. */
export interface ShownText {
  readonly item?: string;
  readonly topic?: string;
  /** Moves when the text was rewritten, so its words are read again. */
  readonly stamp?: string;
}

/** What the plugin that keeps the words gives. `read` answers the SAME list while nothing changed. */
export interface ProseWords {
  read(shown: ShownText): readonly ProseTerm[];
  watch(shown: ShownText, changed: () => void): () => void;
}

const NONE: readonly ProseTerm[] = [];
const ShownTextContext = createContext<ShownText | undefined>(undefined);

/** Says what the texts below show; `undefined` says nothing (the meaning of a word is not explained again inside its own tip). */
export function ShownTextProvider({
  shown,
  children,
}: {
  readonly shown: ShownText | undefined;
  readonly children: ReactNode;
}) {
  const { item, topic, stamp } = shown ?? {};
  const value = useMemo<ShownText | undefined>(
    () =>
      item === undefined && topic === undefined
        ? undefined
        : {
            ...(item === undefined ? {} : { item }),
            ...(topic === undefined ? {} : { topic }),
            ...(stamp === undefined ? {} : { stamp }),
          },
    [item, topic, stamp],
  );
  return <ShownTextContext.Provider value={value}>{children}</ShownTextContext.Provider>;
}

const wordsIn = (provided: unknown): ProseWords | undefined => {
  const words = provided as Partial<ProseWords> | null | undefined;
  return typeof words?.read === 'function' && typeof words.watch === 'function' ? (words as ProseWords) : undefined;
};

const nameKey = (name: string): string => name.trim().toLowerCase();

/** Both lists as one, each name once in any case: a word whose name is taken goes, another name that is taken goes alone. */
const joined = (own: readonly ProseTerm[], given: readonly ProseTerm[]): readonly ProseTerm[] => {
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
 * a name that both hold is the page's. The list is the same object until a word changes, so no text is read again for nothing.
 */
export function useShownWords(own?: readonly ProseTerm[]): readonly ProseTerm[] | undefined {
  const shown = useContext(ShownTextContext);
  const daemon = useViewPlace()?.daemon;
  const provided = wordsIn(useAppHook(shown === undefined ? undefined : daemon, PROSE_WORDS_HOOK));
  const watch = useCallback(
    (changed: () => void) =>
      provided === undefined || shown === undefined ? () => undefined : provided.watch(shown, changed),
    [provided, shown],
  );
  const read = useCallback(
    () => (provided === undefined || shown === undefined ? NONE : provided.read(shown)),
    [provided, shown],
  );
  const given = useSyncExternalStore(watch, read, read);
  return useMemo(() => (given.length === 0 ? own : joined(own ?? [], given)), [own, given]);
}
