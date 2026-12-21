import { InstantSchema } from '@ferretry/std';
import type { WardenStatusView } from './protocol.ts';
import type { ConnectivityPorts, OutageStore } from './connectivity.ts';
import { openOutage } from './outage.ts';
import { isoFromMs } from './time.ts';

type HistoryStore = Pick<OutageStore, 'read'>;
type NetworkStatus = Pick<WardenStatusView, 'network'>;

// Keep the bounded answer until the underlying I/O settles: repeated polls must not stack held reads or waiters.
const pending = new WeakMap<HistoryStore, Promise<NetworkStatus>>();

/** History only, with a 250 ms deadline. StatePort reads cannot be cancelled; unreadable or held history is unknown. */
export async function networkStatus(
  store: HistoryStore | undefined,
  after: ConnectivityPorts['after'],
): Promise<NetworkStatus> {
  if (store === undefined) return {};
  const running = pending.get(store);
  if (running !== undefined) return await running;
  const answer = new Promise<NetworkStatus>(resolve => {
    const cancel = after(250, () => resolve({}));
    void readStatus(store).then(status => {
      cancel();
      pending.delete(store);
      resolve(status);
    });
  });
  pending.set(store, answer);
  return await answer;
}

async function readStatus(store: HistoryStore): Promise<NetworkStatus> {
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
