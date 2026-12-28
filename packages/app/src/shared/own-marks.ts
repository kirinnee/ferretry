/**
 * WORDS MARKED BY A SURFACE THAT KEEPS ITS OWN MARKS. A terminal paints its screen itself, so the page's selection never holds its words:
 * it says here what is marked, where that stands and how to let go of it, and the app's one Quote button (`quote-selection.tsx`) treats
 * them as any other marked words. One surface at a time: what is marked last is what is quoted.
 */
import type { MarkedPlace } from './at-marked-words.tsx';
import type { QuoteSourceOf } from './quote-selection.tsx';

export interface OwnMarks {
  readonly text: string;
  readonly source: QuoteSourceOf;
  readonly place: MarkedPlace;
  /** The words went into a message: the surface takes its marks away. */
  readonly clear: () => void;
}

let offered: OwnMarks | undefined;
const listeners = new Set<() => void>();
const say = (next: OwnMarks | undefined): void => {
  if (next === offered) return;
  offered = next;
  for (const listener of [...listeners]) listener();
};

export const ownMarks = {
  read: (): OwnMarks | undefined => offered,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** These are marked now. The answer takes exactly these back, never what another surface said since. */
  offer: (marks: OwnMarks): (() => void) => {
    say(marks);
    return () => {
      if (offered === marks) say(undefined);
    };
  },
  /** The reader wants no button for them. */
  dismiss: (): void => say(undefined),
};
