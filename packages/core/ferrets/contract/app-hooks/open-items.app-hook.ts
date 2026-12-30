import { isRecord } from './shared/is-record.ts';

/**
 * `ferrets.open-items`: the open agenda items of one ferret, for the moment a PERSON stops it. The items are the Agenda's, so the Agenda PROVIDES
 * this over its own client on one daemon; Ferrets OFFERS the name and asks, in its one stop window, whether they are closed too. Without a
 * provider the window asks only about the stop.
 */
export const FERRETS_OPEN_ITEMS_HOOK = 'ferrets.open-items' as const;

export interface FerretsOpenItems {
  /** How many open items {@link closeAll} would close now. One read of the machine; it changes nothing. */
  readonly count: (ferret: string) => Promise<number>;
  /** Closes them all as not needed (nothing in them is answered) and says how many were closed. */
  readonly closeAll: (ferret: string) => Promise<number>;
  /**
   * Takes them off this device's lists NOW, while the stop runs; the machine is told nothing. The answer ends it: `true` once they are closed, `false`
   * when they stay open, and either way the lists say again what the machine says. A provider of an older computer has none.
   */
  readonly putAside?: (ferret: string) => (closed: boolean) => void;
}

/** A provided value is read only when it has the shape: anything else is no provider. */
export const isFerretsOpenItems = (value: unknown): value is FerretsOpenItems =>
  isRecord(value) && typeof value.count === 'function' && typeof value.closeAll === 'function';

export default { name: FERRETS_OPEN_ITEMS_HOOK, narrow: isFerretsOpenItems } as const;
