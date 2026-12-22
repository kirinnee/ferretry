/**
 * Read this daemon's quota rows once, again when Usage says a login was paused or resumed, and again every five minutes while
 * mounted (the daemon collects every five minutes), so a page left open does not let its reading go old by itself. A read that
 * fails AFTER one succeeded keeps the last rows and their time: the reading is then as old as it is, and the tiles say so.
 */

import { LoginPaused, LoginResumed } from '@ferretry/plugin-usage/contract';
import { useEffect, useState } from 'react';
import type { LiveRuntimesClient } from '../lib/client.ts';
import { NO_USAGE, type UsageRows, readUsageRows } from '../lib/usage-feed.ts';

/** The daemon's own refresh period for the feed. */
export const USAGE_REREAD_MS = 5 * 60_000;

export const useUsageRows = (client: LiveRuntimesClient): UsageRows => {
  const [read, setRead] = useState<UsageRows>(NO_USAGE);
  useEffect(() => {
    let live = true;
    const load = (): void => {
      void readUsageRows(client).then(next => {
        if (!live) return;
        setRead(held => (next.error !== null && held.error === null && held.at !== null ? held : next));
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
