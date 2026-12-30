import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WaitOffer, Waits } from '../../contract/index.ts';
import type { AgendaRuntime, RuntimeClient } from '../lib/agenda-runtime.ts';
import { NO_WAITS, readCanWait, readWaits } from '../lib/item-waits.ts';

/** How long after a change the waits are read again: a burst of changes is one read. */
const READ_AGAIN_MS = 400;

/** The items that wait for something, read when the page opens, after every change of an item and when the connection is back. */
export function useItemWaits(runtime: Pick<AgendaRuntime, 'client' | 'onBack'>): {
  readonly waits: Waits;
  readonly again: () => void;
} {
  const [waits, setWaits] = useState<Waits>(NO_WAITS);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const client: RuntimeClient = runtime.client;
  const { onBack } = runtime;
  const here = useRef(true);
  const read = useCallback(() => void readWaits(client).then(next => here.current && setWaits(next)), [client]);
  const again = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(read, READ_AGAIN_MS);
  }, [read]);
  useEffect(() => {
    here.current = true;
    read();
    const leave = [client.subscribe?.(AsksChangedV2, again), onBack?.(again)];
    return () => {
      here.current = false;
      clearTimeout(timer.current);
      for (const each of leave) each?.();
    };
  }, [again, client, onBack, read]);
  return { waits, again };
}

/** What one open item can wait for: read once when `ask` is there, and again when it was put off or changed (`turn`). */
export function useCanWait(
  client: RuntimeClient,
  ask: string | undefined,
  tasks: readonly string[],
  turn: string,
): readonly WaitOffer[] {
  const [can, setCan] = useState<readonly WaitOffer[]>([]);
  const named = tasks.join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies(turn): the item changed, so what it can wait for may have too
  useEffect(() => {
    if (ask === undefined) {
      setCan([]);
      return;
    }
    let here = true;
    void readCanWait(client, ask, named === '' ? [] : named.split(',')).then(next => here && setCan(next));
    return () => {
      here = false;
    };
  }, [ask, client, named, turn]);
  return can;
}
