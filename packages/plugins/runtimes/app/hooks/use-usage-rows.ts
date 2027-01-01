/**
 * Read this daemon's quota rows once, again when a login changed or Usage says one was paused or resumed, and again every two minutes
 * while mounted (as the side bar does), so two parts of one page never show two different numbers for long. A read that
 * fails AFTER one succeeded keeps the last rows and their time: the reading is then as old as it is, and the tiles say so.
 *
 * `settled` says the FIRST read has finished, however it ended (answered, failed, or Usage is off): until then the rows are
 * only the empty start, and a page that orders or fills from them would be ordering from nothing. Quota is optional, so a read
 * that never answers counts as finished after `USAGE_FIRST_READ_MS`: a late answer still lands, and greys a tile in place.
 */

export interface UsageReading extends UsageRows {
  readonly settled: boolean;
}

import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { LoginPaused, LoginResumed } from '@ferretry/plugin-usage/contract';
import { useEffect, useState } from 'react';
import type { LiveRuntimesClient } from '../lib/client.ts';
import { NO_USAGE, type UsageRows, readUsageRows } from '../lib/usage-feed.ts';

/** How often an open page reads the rows again: what Usage's own store does. The daemon answers from its record and asks no maker. */
export const USAGE_REREAD_MS = 2 * 60_000;

/** The longest the first read may keep the runtimes waiting. */
export const USAGE_FIRST_READ_MS = 3_000;

export const useUsageRows = (client: LiveRuntimesClient): UsageReading => {
  const [read, setRead] = useState<UsageReading>({ ...NO_USAGE, settled: false });
  useEffect(() => {
    let live = true;
    // Quota is optional: past this the runtimes are drawn without it, and an answer that comes later is still taken.
    const giveUp = setTimeout(
      () => setRead(held => (held.settled ? held : { ...held, settled: true })),
      USAGE_FIRST_READ_MS,
    );
    const load = (): void => {
      void readUsageRows(client).then(next => {
        if (!live) return;
        clearTimeout(giveUp);
        setRead(held =>
          next.error !== null && held.error === null && held.at !== null ? held : { ...next, settled: true },
        );
      });
    };
    load();
    const stops = [
      client.subscribe?.(LoginChanged, load),
      client.subscribe?.(LoginPaused, load),
      client.subscribe?.(LoginResumed, load),
    ];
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
