/**
 * Read this daemon's quota rows once, again when Usage says a login was paused or resumed, and again every five minutes while
 * mounted (the daemon collects every five minutes), so a page left open does not let its reading go old by itself. A read that
 * fails AFTER one succeeded keeps the last rows and their time: the reading is then as old as it is, and the tiles say so.
 *
 * `settled` says the FIRST read has finished, however it ended (answered, failed, or Usage is off): until then the rows are
 * only the empty start, and a page that orders or fills from them would be ordering from nothing.
 */

export interface UsageReading extends UsageRows {
  readonly settled: boolean;
}

import { LoginPaused, LoginResumed } from '@ferretry/plugin-usage/contract';
import { useEffect, useState } from 'react';
import type { LiveRuntimesClient } from '../lib/client.ts';
import { NO_USAGE, type UsageRows, readUsageRows } from '../lib/usage-feed.ts';

/** The daemon's own refresh period for the feed. */
export const USAGE_REREAD_MS = 5 * 60_000;

export const useUsageRows = (client: LiveRuntimesClient): UsageReading => {
  const [read, setRead] = useState<UsageReading>({ ...NO_USAGE, settled: false });
  useEffect(() => {
    let live = true;
    const load = (): void => {
      void readUsageRows(client).then(next => {
        if (!live) return;
        setRead(held =>
          next.error !== null && held.error === null && held.at !== null ? held : { ...next, settled: true },
        );
      });
    };
    load();
    const stops = [client.subscribe?.(LoginPaused, load), client.subscribe?.(LoginResumed, load)];
    const again = setInterval(load, USAGE_REREAD_MS);
    return () => {
      live = false;
      clearInterval(again);
      for (const stop of stops) stop?.();
    };
  }, [client]);
  return read;
};
