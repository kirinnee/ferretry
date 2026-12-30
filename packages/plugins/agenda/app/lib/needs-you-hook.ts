/**
 * `ferrets.needs-you`, PROVIDED (docs/standards: app hooks, §5.2). Ferrets' list gathers the ferrets that wait on the
 * owner into "Needs you"; which ferrets wait is this half's fact (its asks on the owner's turn), so this half answers it, over
 * its own client on one daemon. The value is the machine's `in: 'me'` lists (the items and the Requests, one Find page each) grouped by ferret
 * (`needsYouFerrets`: a ferret's resting asks and notices wait on nobody), kept live while a list watches it and re-read when
 * Asks says an ask changed.
 *
 * Nothing is read until something watches, and the last release stops the subscription.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretNeedsYou, FerretNeedsYouTarget, FerretsNeedsYou } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { browserListRefreshEnvironment, daemonOfClient, ListRefresh, type ListRefreshEnvironment } from '@ferretry/app';
import { AskStore } from './ask-store.ts';
import { boardOf } from './ask-answer.ts';
import { chatLineMode, type ChatLineMode } from './chat-line-mode.ts';
import { ferretItems, type Refusals } from './ferret-order.ts';
import { daemonConnection } from './machine.ts';
import { needsYouFerrets } from './needs-you-rows.ts';
import { readWaiting, waitingIn, walkWaiting } from './waiting-lists.ts';

/**
 * One ferret that waits on the owner, with the two facts the app shell's side toggle needs to count it WITHOUT repeating the
 * agenda line: how many ITEMS are on the owner's turn (the number the line's pill says; a Request is not in it) and whether this ferret's chat draws
 * the line (agenda mode on). It adds to Ferrets' entry; it changes none of it.
 */
interface AgendaNeedsYouEntry extends FerretNeedsYou {
  readonly waitingOnOwner: number;
  readonly lineShown: boolean;
}

export interface AgendaNeedsYou extends FerretsNeedsYou {
  readonly needing: () => ReadonlyMap<string, AgendaNeedsYouEntry>;
}

/** The shortest gap between two reads of the list: a burst of asks is one read. */
const NEEDS_YOU_REFRESH_MIN_MS = 750;

export function createNeedsYou(
  client: Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe' | 'conditional' | 'heldStore' | 'keeps'>>,
  environment: ListRefreshEnvironment = browserListRefreshEnvironment,
  lines: ChatLineMode = chatLineMode,
  /** The device's one ask store, when the half has it: the list is then read once for the nav panel, the badge and this. */
  store: AskStore = new AskStore(),
  /** Takes the names Ferrets' list drew (`named`), so the first page can name a ferret with no read of its own. */
  learn?: (titles: ReadonlyMap<string, string>) => void,
  /** The answers this machine did not take, which stand first. */
  refusals: () => Refusals = () => [],
): AgendaNeedsYou {
  const connection = daemonConnection({ daemonId: daemonOfClient(client) ?? 'this-daemon' });
  const refresh = new ListRefresh(
    async () => {
      await readWaiting(store, connection.daemonId, client);
      await walkWaiting(store, connection.daemonId, client, 3);
    },
    environment,
    NEEDS_YOU_REFRESH_MIN_MS,
  );
  const listeners = new Set<() => void>();
  let held: ReadonlyMap<string, AgendaNeedsYouEntry> = new Map();
  let watching = 0;
  let stop: (() => void) | undefined;
  let stopLines: (() => void) | undefined;

  // One function per ferret for as long as the hook lives (an entry that did not change is the same entry, so a list does not draw again for it).
  const openers = new Map<string, () => FerretNeedsYouTarget | undefined>();
  /**
   * Asked at the moment of a plain press on a ferret's number: the FIRST open item of this ferret (in the order the next item follows by itself) that waits on the owner, read from the store NOW (the
   * number may be seconds old: an item answered or put off on another device is not in the store's list any more, and then the chat opens).
   * A Request has no item page, so only items count here.
   */
  const firstOf = (ferret: string): (() => FerretNeedsYouTarget | undefined) => {
    const known = openers.get(ferret);
    if (known !== undefined) return known;
    const made = (): FerretNeedsYouTarget | undefined => {
      // The first of the ferret's one order, so it opens at "1 of 4" (`ferret-order.ts`).
      const first = ferretItems(waitingIn(store, connection.daemonId).items, ferret, 'needs', refusals())[0];
      return first === undefined
        ? undefined
        : { plugin: 'agenda', screen: 'agenda-ask', params: { ferret: boardOf(first), ask: first.id } };
    };
    openers.set(ferret, made);
    return made;
  };
  const rebuild = (): void => {
    // A held page is what this device remembers: it is never counted as waiting (`waitingIn` leaves its rows out).
    const waiting = waitingIn(store, connection.daemonId);
    const items = new Map(needsYouFerrets(waiting.items).map(ferret => [ferret.ferret, ferret.count]));
    const next = new Map<string, AgendaNeedsYouEntry>();
    for (const ferret of needsYouFerrets(waiting.rows))
      next.set(ferret.ferret, {
        count: ferret.count,
        latestAt: ferret.latestAt,
        ask: ferret.ask,
        // A ferret with only Requests (a permission, a password) has no item to open: no function, the number stays text.
        ...((items.get(ferret.ferret) ?? 0) > 0 ? { first: firstOf(ferret.ferret) } : {}),
        waitingOnOwner: items.get(ferret.ferret) ?? 0,
        lineShown: lines.shown(connection.daemonId, ferret.ferret),
      });
    // The store is shared: it moves for every list of the machine, and this answer only when ITS entries changed.
    const same =
      next.size === held.size &&
      [...next].every(([ferret, entry]) => {
        const before = held.get(ferret);
        return (
          before !== undefined &&
          before.count === entry.count &&
          before.waitingOnOwner === entry.waitingOnOwner &&
          before.latestAt === entry.latestAt &&
          before.ask === entry.ask &&
          before.lineShown === entry.lineShown
        );
      });
    if (same) return;
    held = next;
    for (const listener of listeners) listener();
  };
  store.subscribe(rebuild);

  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: () => {
      watching += 1;
      if (watching === 1) {
        stopLines = lines.subscribe(rebuild);
        void refresh.request();
        stop = client.subscribe?.(AsksChangedV2, () => void refresh.invalidate());
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        watching -= 1;
        if (watching === 0) {
          stop?.();
          stop = undefined;
          stopLines?.();
          stopLines = undefined;
        }
      };
    },
    needing: () => held,
    ...(learn === undefined ? {} : { named: learn }),
  };
}

const SHARED = new WeakMap<object, FerretsNeedsYou>();

/** One machine's needs-you value, made once per client: Ferrets' list (`ferrets.needs-you`) reads it. */
export const needsYouOf = (
  client: Parameters<typeof createNeedsYou>[0],
  store?: AskStore,
  learn?: (titles: ReadonlyMap<string, string>) => void,
  refusals?: () => Refusals,
): FerretsNeedsYou => {
  const known = SHARED.get(client);
  if (known !== undefined) return known;
  const made = createNeedsYou(client, undefined, undefined, store, learn, refusals);
  SHARED.set(client, made);
  return made;
};
