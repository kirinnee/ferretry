/**
 * THE ITEMS OF A FERRET THAT IS BEING STOPPED, put aside on this device: the person said "Stop and close them", so they leave every list and number of
 * this device at the press, while the stop (some seconds) and the closing run behind. The machine still has them open until then.
 *
 * It is a rule, not a list of ids: an item the ferret raises in its last seconds, or one on a page that is read meanwhile, is closed with the others and is
 * hidden with them. Which items those are is the rule the machine closes by ({@link isOwnItem}), so nothing else ever goes.
 *
 * It ends in one of two ways, and nothing is drawn again from memory: the lists are read once more, and the machine says what is open.
 *   - closed: a read that was SENT before the closing was over still has them open, so such a read stays filtered; a later one does not;
 *   - not closed (the stop or the closing was refused): nothing is hidden any more.
 */

import { type AskRow, ferretsOfAsk } from '@ferretry/core-asks/contract/v2';
import { isOwnItem } from '../../contract/index.ts';
import type { DaemonId } from './machine.ts';

/** Longer than any read is out: after it a finished closing hides nothing and is forgotten. */
const OVER_MS = 120_000;

interface Aside {
  readonly ferret: string;
  /** When the closing was over (epoch ms); `undefined` while it runs. */
  closedAt: number | undefined;
}

/** `back`: the lists are to be read again. Else rows only go. */
type AsideListener = (daemon: DaemonId, back: boolean) => void;

export class PutAside {
  readonly #asides = new Map<DaemonId, Set<Aside>>();
  readonly #listeners = new Set<AsideListener>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Puts them aside. The answer ends it, once: `true` when the machine closed them. */
  put(daemon: DaemonId, ferret: string): (closed: boolean) => void {
    const here = this.#asides.get(daemon) ?? new Set<Aside>();
    for (const each of here) if (each.closedAt !== undefined && this.now() - each.closedAt > OVER_MS) here.delete(each);
    const mine: Aside = { ferret, closedAt: undefined };
    here.add(mine);
    this.#asides.set(daemon, here);
    this.#tell(daemon, false);
    let over = false;
    return closed => {
      if (over) return;
      over = true;
      if (closed) mine.closedAt = this.now();
      else here.delete(mine);
      this.#tell(daemon, true);
    };
  }

  /** Whether a row of a read that was sent at `sentAt` is hidden. */
  hides(daemon: DaemonId, row: AskRow, sentAt: number): boolean {
    if (row.state !== 'open' || !isOwnItem(row)) return false;
    const ferrets = this.#during(daemon, sentAt).map(each => each.ferret);
    return ferrets.length > 0 && ferretsOfAsk(row).some(ferret => ferrets.includes(ferret));
  }

  /** Whether anything was aside when a read was sent: the machine's own count then still has it. */
  some = (daemon: DaemonId, sentAt: number): boolean => this.#during(daemon, sentAt).length > 0;

  subscribe(listener: AsideListener): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** What a read sent then may still hold. The read after a closing starts in the very millisecond the closing ended: it is a later one. */
  #during(daemon: DaemonId, sentAt: number): readonly Aside[] {
    return [...(this.#asides.get(daemon) ?? [])].filter(each => each.closedAt === undefined || sentAt < each.closedAt);
  }

  #tell(daemon: DaemonId, back: boolean): void {
    for (const listener of [...this.#listeners]) listener(daemon, back);
  }
}

/** The device's one: the lists of the pages and the number on the Agenda's door hold stores of their own, and all of them ask it. */
export const putAside = new PutAside();
