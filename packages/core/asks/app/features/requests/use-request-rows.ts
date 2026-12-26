/**
 * THE REQUESTS READ LIVE: read when the page opens, again whenever Asks says an ask changed (`AsksChangedV2`), and again on a
 * press. Holds nothing of its own beyond the last read.
 */
import { isStepUpRefusal } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AsksChangedV2 } from '../../../contract/v2/index.ts';
import { reasonOf } from '../asks/asks-api.ts';
import { readFerretNames } from './ferret-names.ts';
import {
  bringBackRequest,
  laterRequest,
  laterUntil,
  putAwayRequest,
  type RequestRows,
  readRequestRows,
} from './requests-rows.ts';

type RowsClient = Pick<PluginClient, 'call' | 'subscribe'>;

type RequestRowsRead =
  | { readonly status: 'loading' }
  /** The daemon wants the passkey step-up for the read, and the owner has not (yet) confirmed. */
  | { readonly status: 'confirm' }
  | { readonly status: 'failed'; readonly message: string }
  | ({ readonly status: 'ready' } & RequestRows);

export interface RequestRowsView {
  readonly read: RequestRowsRead;
  /** The ferrets' names by id, for the line that says who asks (empty until read, and when the list cannot be). */
  readonly names: ReadonlyMap<string, string>;
  /** Read again; `loud` is a press the owner made, so the passkey is asked for if the daemon wants it. */
  readonly refresh: (loud: boolean) => void;
  /** Later: park one Request until tomorrow at 9 AM; the page is read again after, whatever came of it. */
  readonly later: (id: string) => Promise<void>;
  /** Bring a parked Request back to the top of the page; the page is read again after. */
  readonly bringBack: (id: string) => Promise<void>;
  /** Put away an ended login or a signed-out GitHub account; the page is read again after. */
  readonly putAway: (id: string) => Promise<void>;
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

export function useRequestRows(client: RowsClient): RequestRowsView {
  const [read, setRead] = useState<RequestRowsRead>({ status: 'loading' });
  const generation = useRef(0);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(NO_NAMES);

  const refresh = useCallback(
    (loud: boolean): void => {
      generation.current += 1;
      const mine = generation.current;
      readRequestRows(client, { quiet: !loud }).then(
        rows => {
          if (generation.current === mine) setRead({ status: 'ready', ...rows });
        },
        (error: unknown) => {
          if (generation.current !== mine) return;
          setRead(isStepUpRefusal(error) ? { status: 'confirm' } : { status: 'failed', message: reasonOf(error) });
        },
      );
    },
    [client],
  );

  const act = useCallback(
    async (run: () => Promise<void>): Promise<void> => {
      try {
        await run();
      } finally {
        refresh(false);
      }
    },
    [refresh],
  );
  const later = useCallback((id: string) => act(() => laterRequest(client, id, laterUntil(new Date()))), [act, client]);
  const bringBack = useCallback((id: string) => act(() => bringBackRequest(client, id)), [act, client]);
  const putAway = useCallback((id: string) => act(() => putAwayRequest(client, id)), [act, client]);

  useEffect(() => {
    // The names come once: a ferret keeps its name, and a row that has none yet says its id.
    readFerretNames(client).then(setNames, () => undefined);
  }, [client]);

  useEffect(() => {
    refresh(false);
    return client.subscribe(AsksChangedV2, () => refresh(false));
  }, [client, refresh]);

  return { read, names, refresh, later, bringBack, putAway };
}
