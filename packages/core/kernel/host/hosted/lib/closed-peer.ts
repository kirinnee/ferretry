import type { BusApi, BusPeer, SendableApi } from '../../../contract/bus/index.ts';
import { fail } from '../../../bus/index.ts';

/** What every call to a process that is not up (starting, restarting, stopped) gets: `closed`, at once, never a wait. */
export function closedPeer<Remote extends SendableApi<Remote>>(): BusPeer<Remote> {
  const closed = fail('closed');
  const peer: BusPeer<BusApi> = {
    call: () => Promise.resolve(closed),
    cancel: () => undefined,
    onEvent: () => () => undefined,
    open: (_topic, _from, listener) => {
      listener({ kind: 'end', error: closed.error });
      return () => undefined;
    },
  };
  return peer as unknown as BusPeer<Remote>;
}
