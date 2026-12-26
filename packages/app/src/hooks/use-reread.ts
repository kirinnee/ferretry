import type { EventDef } from '@ferretry/kernel/contract';
import { useEffect, useRef } from 'react';
import { useComputerBack } from '../home/computer-back.ts';

/** What a screen needs of the machine's event feed: the client's `subscribe` (a client with none hears nothing). */
export interface RereadClient {
  readonly subscribe?: <Name extends string, Payload>(
    event: EventDef<Name, Payload>,
    listener: (payload: Payload) => void,
  ) => () => void;
}

/** One event a screen listens to, and (optionally) which of its payloads count. */
export interface RereadSource {
  /** The event's name: the identity of the subscription, so a new array on every render never subscribes anew. */
  readonly name: string;
  readonly attach: (client: RereadClient, fire: () => void) => () => void;
}

/**
 * Listens to `event`, and wakes the screen only for the payloads `keep` lets through (all by default). Listen NARROWLY: a screen that
 * shows only names, or which logins exist, leaves out the events that come often (a login's `status`), which cost reads over the relay.
 */
export const whenEvent = <Name extends string, Payload>(
  event: EventDef<Name, Payload>,
  keep: (payload: Payload) => boolean = () => true,
): RereadSource => ({
  name: event.name,
  attach: (client, fire) =>
    client.subscribe?.(event, payload => {
      // A payload the screen cannot judge is read as "it moved": one more quiet read costs little, a missed change costs a stale list.
      let wanted = true;
      try {
        wanted = keep(payload);
      } catch {
        wanted = true;
      }
      if (wanted) fire();
    }) ?? (() => undefined),
});

/**
 * What a background read is told: it is the page's own, never a person's, so it must not open a passkey prompt (`quiet`), and it
 * ENDS when the screen goes to another computer or closes (`signal`): a screen passes both to its call and draws the answer only
 * while `!signal.aborted`, so an old computer's list never stands under the new one's name.
 */
export interface BackgroundRead {
  readonly quiet: true;
  readonly signal: AbortSignal;
}

/**
 * A SCREEN THAT READ ITS LIST ONCE READS IT AGAIN WHEN THE MACHINE SAYS IT MOVED. The list a screen draws (the runtimes a ferret may
 * start in, the logins a budget is set for) changes from another device, from `fy` or from a sign-in that finished by itself; a screen
 * that never listened shows the old one until the page is reloaded.
 *
 * - Reads again on each event of `sources`, and ALSO when this computer's event feed comes back after a gap (the feed has no memory:
 *   what changed while a phone slept or the link was down is never sent later).
 * - ONE read at a time and at most ONE waiting: events that come while a read is on its way set a single "once more", so ten events
 *   are two reads, not ten, and nothing is lost. Never a timer.
 * - A BACKGROUND read: `read` gets `{ quiet: true, signal }` for its call, so it never opens the passkey dialog and ends (aborted) when
 *   the client changes or the screen closes. A read that fails leaves the old list where it is, and nothing is said.
 * - `sources` may be a new array on every render: only the events' names say whether it is the same subscription.
 *
 * The screen keeps what a person typed or chose in its own state; this hook only asks it to swap its LIST.
 */
export function useReread(
  client: RereadClient,
  sources: readonly RereadSource[],
  read: (call: BackgroundRead) => Promise<unknown>,
): void {
  const latest = useRef(read);
  latest.current = read;
  const live = useRef(true);
  /** The reads of the current client share one signal; a new client (another computer) or closing the screen aborts it. */
  const ending = useRef(new AbortController());
  const running = useRef(false);
  const again = useRef(false);
  const fire = useRef<() => void>(() => undefined);
  fire.current = () => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    void (async () => {
      try {
        do {
          again.current = false;
          if (!live.current || ending.current.signal.aborted) return;
          try {
            await latest.current({ quiet: true, signal: ending.current.signal });
          } catch {
            // Quiet: the list on screen stays, nothing jumps up.
          }
        } while (again.current && live.current && !ending.current.signal.aborted);
      } finally {
        running.current = false;
      }
    })();
  };
  const key = sources.map(source => source.name).join(',');
  const held = useRef(sources);
  held.current = sources;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the identity of the events listened to
  useEffect(() => {
    live.current = true;
    ending.current = new AbortController();
    const stops = held.current.map(source => source.attach(client, () => fire.current()));
    return () => {
      live.current = false;
      ending.current.abort();
      for (const stop of stops) stop();
    };
  }, [client, key]);
  useComputerBack(() => fire.current());
}
