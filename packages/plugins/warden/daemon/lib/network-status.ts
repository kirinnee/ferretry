import { InstantSchema } from '@ferretry/std';
import type { WardenStatusView } from './protocol.ts';
import type { OutageStore } from './connectivity.ts';
import { openOutage } from './outage.ts';
import { isoFromMs } from './time.ts';

/** History for the status line only. A read never runs a probe; unreadable history remains unknown. */
export async function networkStatus(
  store: Pick<OutageStore, 'read'> | undefined,
): Promise<Pick<WardenStatusView, 'network'>> {
  if (store === undefined) return {};
  try {
    const outage = openOutage(await store.read());
    return {
      network:
        outage === undefined
          ? { offline: false }
          : { offline: true, since: InstantSchema.parse(isoFromMs(outage.since)) },
    };
  } catch {
    return {};
  }
}
