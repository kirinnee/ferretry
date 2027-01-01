/**
 * Read this daemon's quota rows once, again when Usage says a login was paused or resumed, and again every five minutes while
 * mounted (the daemon collects every five minutes), so a page left open does not let its reading go old by itself. A read that
 * fails AFTER one succeeded keeps the last rows and their time: the reading is then as old as it is, and the tiles say so.
 * Rows this device kept from an earlier opening are no such read: they stay too, and the failure is said beside them.
 *
 * `settled` says the FIRST read has finished, however it ended (answered, failed, or Usage is off): until then the rows are
 * only the empty start, and a page that orders or fills from them would be ordering from nothing. Quota is optional, so a read
 * that never answers counts as finished after `USAGE_FIRST_READ_MS`: a late answer still lands, and greys a tile in place.
 */

export interface UsageReading extends UsageRows {
  readonly settled: boolean;
}

import { LoginPaused, LoginResumed } from '@ferretry/plugin-usage/contract';
import { keptFirst } from '@ferretry/app';
import { useEffect, useState } from 'react';
import type { LiveRuntimesClient } from '../lib/client.ts';
import { NO_USAGE, type UsageRows, readUsageRows } from '../lib/usage-feed.ts';

/** The daemon's own refresh period for the feed. */
export const USAGE_REREAD_MS = 5 * 60_000;

/** The longest the first read may keep the runtimes waiting. */
export const USAGE_FIRST_READ_MS = 3_000;

export const useUsageRows = (client: LiveRuntimesClient): UsageReading => {
  const [read, setRead] = useState<UsageReading>({ ...NO_USAGE, settled: false });
  useEffect(() => {
    let live = true;
    /** Whether the machine itself has answered since this page was opened. */
    let heard = false;
    // Quota is optional: past this the runtimes are drawn without it, and an answer that comes later is still taken.
    const giveUp = setTimeout(
      () => setRead(held => (held.settled ? held : { ...held, settled: true })),
      USAGE_FIRST_READ_MS,
    );
    const load = (): void => {
      const showKept = (kept: UsageRows): void => {
        if (!live) return;
        clearTimeout(giveUp);
        // Nothing kept is newer than what is shown already.
        setRead(held => (held.at === null ? { ...kept, settled: true } : held));
      };
      const show = (next: UsageRows): void => {
        if (!live) return;
        clearTimeout(giveUp);
        if (next.error === null) heard = true;
        const said = heard ? null : `${next.error} The numbers shown are the last ones this device read.`;
        setRead(held =>
          next.error !== null && held.at !== null
            ? { ...held, error: said, settled: true }
            : { ...next, settled: true },
        );
      };
      void keptFirst(client, readUsageRows, showKept).then(show);
    };
    load();
    const stops = [client.subscribe?.(LoginPaused, load), client.subscribe?.(LoginResumed, load)];
    const again = setInterval(load, USAGE_REREAD_MS);
    return () => {
      live = false;
      clearTimeout(giveUp);
      clearInterval(again);
      for (const stop of stops) stop?.();
    };
  }, [client]);
  return read;
};
