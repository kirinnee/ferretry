import { isRecord } from './shared/is-record.ts';

/** Which of this daemon's ferrets have open items waiting on the owner. */
export const FERRETS_NEEDS_YOU_HOOK = 'ferrets.needs-you' as const;

/** Where a press on a ferret's number goes, spelled as the shell's route table takes it (`useScreenHref(daemon, plugin, screen, params)`). */
export interface FerretNeedsYouTarget {
  readonly plugin: string;
  readonly screen: string;
  readonly params: Readonly<Record<string, string>>;
}

/** One ferret that waits on the owner. */
export interface FerretNeedsYou {
  /** How many open items wait on the owner: the count badge. Always 1 or more. */
  readonly count: number;
  /** When the newest of them began waiting, as an instant: the group lists the newest first. */
  readonly latestAt: string;
  /** The first open item's ask, in the owner's words: the row's one-line preview. May be empty. */
  readonly ask: string;
  /**
   * OPTIONAL (added only; absent = the number stays text, as before). Asked at the moment of a plain press on the number, answered from what the
   * provider already holds (no call to the machine, no waiting): the screen of this ferret's FIRST open item that waits on the owner, in the SAME order in
   * which the next item follows by itself after an answer (the Inbox's order), so pressing and going on never jump; one that came back from "later"
   * stands where that order puts it. `undefined` = none is left, or only put off:
   * the press then opens the ferret's chat. The same function for the same ferret while its entry stands, so a list does not draw again for it.
   */
  readonly oldest?: () => FerretNeedsYouTarget | undefined;
}

/** `ferrets.needs-you`: the ferrets of the daemon the provider was built for that wait on the owner, by ferret id. */
export interface FerretsNeedsYou {
  readonly subscribe: (listener: () => void) => () => void;
  /** Keeps the answer read and live until the returned release is called. */
  readonly watch: () => () => void;
  /** The same map until the answer changes. A ferret with nothing open is absent. */
  readonly needing: () => ReadonlyMap<string, FerretNeedsYou>;
  /**
   * Ferrets hands over the names its list shows (ferret id -> the title the list draws) each time its list answers, so the provider
   * can name a ferret without a read of its own: the list is read once on the page, whoever draws a name.
   */
  readonly named?: (titles: ReadonlyMap<string, string>) => void;
}

/** A provided value is read only when it has the shape: anything else is no provider. */
export const isFerretsNeedsYou = (value: unknown): value is FerretsNeedsYou =>
  isRecord(value) &&
  typeof value.subscribe === 'function' &&
  typeof value.watch === 'function' &&
  typeof value.needing === 'function' &&
  (value.named === undefined || typeof value.named === 'function');

export default { name: FERRETS_NEEDS_YOU_HOOK, narrow: isFerretsNeedsYou } as const;
