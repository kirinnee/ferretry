/**
 * THE AGENDA DOOR'S COUNT (`shell.navBadges.agenda`, S4): this machine's share of the number on the Agenda nav entry. The shell
 * builds one per paired, unlocked daemon over its background client and draws the SUM.
 *
 * It is the number of asks on the owner's turn (`in: 'me'`; resting asks and notices that only tell excluded: `needsYouCount`), read as ONE
 * Find page, and the machine's own count when its page gives one. A page with more behind it and no exact count from the machine
 * is a FLOOR (`partial()`: the pill says '25+', never a wrong exact number); when rows that do not count took places on it, it reads a few
 * more pages (bounded) before it says so. A page this device only HOLDS is never counted, and until a
 * live read has ended the last complete number stands (the nav entry is unmounted and mounted again as the owner moves, and a
 * fresh read must not show 12 → 0 → 12). The Requests that wait are in the number too (they stand first in the Inbox), from a read of their own, each once. The badge reads only once the shell subscribes; the last unsubscribe stops it.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { browserListRefreshEnvironment, ListRefresh, type ListRefreshEnvironment } from '@ferretry/app';
import { daemonOfClient } from '../shell.ts';
import type { RuntimeClient } from './agenda-runtime.ts';
import { ME_QUERY, ME_REQUESTS_QUERY } from './ask-find.ts';
import { AskStore } from './ask-store.ts';
import { needsYouCount } from './group-asks.ts';
import { daemonConnection } from './machine.ts';
import { putAside } from './put-aside.ts';

/** The shape the shell takes (`NavBadge`): this machine's share, and a way to hear it change. */
export interface InboxBadge {
  readonly count: () => number;
  /** The count is a floor: the read did not reach the end and the machine gave no exact count. */
  readonly partial: () => boolean;
  readonly subscribe: (changed: () => void) => () => void;
}

/** The shortest gap between two reads of the list: a burst of asks is one read. */
const BADGE_REFRESH_MIN_MS = 750;

/** How many more pages are read when the first page holds rows that do not count (notices that only tell, or older than the count). */
export const BADGE_WALK_PAGES = 3;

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
  /** The same of the Requests: read, and kept, apart from the items. */
  let requests = 0;
  let requestsFloor = false;
  /** Whether `known` is a floor (the live list had more behind it and the machine gave no exact count). */
  let floor = false;

  const measure = (): void => {
    const list = store?.list(connection.daemonId, ME_QUERY);
    if (list !== undefined && !list.held && list.next !== undefined && !list.failed) {
      known = list.total ?? needsYouCount(list.rows);
      floor = list.total === undefined && list.next !== null;
    }
    const asked = store?.list(connection.daemonId, ME_REQUESTS_QUERY);
    if (asked !== undefined && !asked.held && asked.next !== undefined && !asked.failed) {
      requests = asked.rows.filter(row => row.request !== undefined).length;
      requestsFloor = requests > 0 && asked.next !== null;
    }
  };

  const start = (): (() => void) => {
    const reads = new AskStore();
    store = reads;
    const refresh = new ListRefresh(
      async () => {
        await Promise.all([
          reads.read(connection.daemonId, client, ME_QUERY),
          reads.read(connection.daemonId, client, ME_REQUESTS_QUERY),
        ]);
        // Rows that do not count stand in the first page, and more pages wait: look a little further before saying a number.
        const { rows } = reads.list(connection.daemonId, ME_QUERY);
        if (needsYouCount(rows) < rows.length || rows.length === 0)
          await reads.walk(connection.daemonId, client, ME_QUERY, BADGE_WALK_PAGES);
      },
      environment,
      BADGE_REFRESH_MIN_MS,
    );
    const changed = (): void => {
      measure();
      for (const listener of [...listeners]) listener();
    };
    const stops = [
      reads.subscribe(changed),
      client.subscribe?.(AsksChangedV2, () => void refresh.invalidate()),
      // The number falls with the items of a ferret that is being stopped, not some seconds after them.
      putAside.subscribe((daemon, back) => {
        if (daemon !== connection.daemonId) return;
        if (back) void refresh.invalidate();
        else reads.asideChanged(daemon);
      }),
    ];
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
      return known + requests;
    },
    partial: () => {
      measure();
      return floor || requestsFloor;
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
