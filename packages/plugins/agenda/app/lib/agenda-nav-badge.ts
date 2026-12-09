/**
 * THE AGENDA DOOR'S COUNT (`shell.navBadges.agenda`, S4): this machine's share of the number on the Agenda nav entry. The shell
 * builds one per paired, unlocked daemon over its background client and draws the SUM.
 *
 * It is the number of asks on the owner's turn (`in: 'me'`, notices and resting asks excluded: `needsYouCount`), read as ONE
 * Find page, and the machine's own count when its page gives one. A page this device only HOLDS is never counted, and until a
 * live read has ended the last complete number stands (the nav entry is unmounted and mounted again as the owner moves, and a
 * fresh read must not show 12 → 0 → 12). The badge reads only once the shell subscribes; the last unsubscribe stops it.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { browserListRefreshEnvironment, ListRefresh, type ListRefreshEnvironment } from '@ferretry/app';
import { daemonOfClient } from '../shell.ts';
import type { RuntimeClient } from './agenda-runtime.ts';
import { ME_QUERY } from './ask-find.ts';
import { AskStore } from './ask-store.ts';
import { needsYouCount } from './group-asks.ts';
import { daemonConnection } from './machine.ts';

/** The shape the shell takes (`NavBadge`): this machine's share, and a way to hear it change. */
export interface InboxBadge {
  readonly count: () => number;
  readonly subscribe: (changed: () => void) => () => void;
}

/** The shortest gap between two reads of the list: a burst of asks is one read. */
const BADGE_REFRESH_MIN_MS = 750;

export const inboxBadgeOf = (
  client: RuntimeClient,
  environment: ListRefreshEnvironment = browserListRefreshEnvironment,
): InboxBadge => {
  const connection = daemonConnection({ daemonId: daemonOfClient(client) ?? 'this-daemon' });
  const listeners = new Set<() => void>();
  let store: AskStore | undefined;
  let stop: (() => void) | undefined;
  /** The last count taken from a LIVE read: what stands while a fresh one is read. */
  let known = 0;

  const measure = (): void => {
    const list = store?.list(connection.daemonId, ME_QUERY);
    if (list !== undefined && !list.held && list.next !== undefined && !list.failed)
      known = list.total ?? needsYouCount(list.rows);
  };

  const start = (): (() => void) => {
    const reads = new AskStore();
    store = reads;
    const refresh = new ListRefresh(
      () => reads.read(connection.daemonId, client, ME_QUERY),
      environment,
      BADGE_REFRESH_MIN_MS,
    );
    const changed = (): void => {
      measure();
      for (const listener of [...listeners]) listener();
    };
    const stops = [reads.subscribe(changed), client.subscribe?.(AsksChangedV2, () => void refresh.invalidate())];
    void refresh.request();
    return () => {
      for (const off of stops) off?.();
      refresh.stop();
      store = undefined;
    };
  };

  return {
    count: () => {
      measure();
      return known;
    },
    subscribe: listener => {
      listeners.add(listener);
      if (listeners.size === 1) stop = start();
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        stop?.();
        stop = undefined;
      };
    },
  };
};
