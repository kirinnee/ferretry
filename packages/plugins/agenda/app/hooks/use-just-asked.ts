/**
 * WHETHER A FERRET JUST ASKED SOMETHING, for the Inbox's empty "Needs an answer". A ferret's own question becomes an ask only
 * after its first minute, so for that minute the list is empty and "All done" would be untrue. The reading is the app's one hook
 * (`useFerretJustAsked`), shared with the first page; this only hands it Ferrets' list, which the Agenda page does not keep live
 * for anything else. So the list is read ONLY while the empty line is on screen (`wanted`), again when Ferrets says a ferret
 * changed, and when the page or the event feed comes back. Not wanted: `no`, and nothing is read.
 */

import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { useEffect, useState } from 'react';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { AgendaFerretStore } from '../lib/ferret-store.ts';
import { browserListRefreshEnvironment, type JustAsked, type JustAskedRow, useFerretJustAsked } from '../shell.ts';

/** On a busy computer some ferret changes every second, and each change is a new list: an empty page reads it this often at most. */
const LIST_MIN_MS = 5_000;

/** The list as the reading takes it; `undefined` while it is not read, or when the last read of it failed (then nothing is known). */
const rowsOf = (ferrets: AgendaFerretStore, daemon: AgendaRuntime['connection']['daemonId']) => {
  const machine = ferrets.getSnapshot().daemons.get(daemon);
  if (machine === undefined || machine.sessions === null || machine.listFailed === true) return undefined;
  return machine.sessions.flatMap(({ config, state }) =>
    state.lastActivityAt === undefined
      ? []
      : [
          {
            id: config.id,
            state: state.status,
            stateAt: state.lastActivityAt,
            // A helper's question goes to its lead first: the reading leaves it out while that lead runs.
            ...(config.parent === undefined ? {} : { parent: config.parent }),
          },
        ],
  );
};

export function useJustAsked({ client, connection }: AgendaRuntime, wanted: boolean): JustAsked {
  const [rows, setRows] = useState<readonly JustAskedRow[] | undefined>(undefined);
  useEffect(() => {
    if (!wanted) return undefined;
    const ferrets = new AgendaFerretStore(client, connection, browserListRefreshEnvironment, LIST_MIN_MS);
    // A page nobody looks at reads nothing; what changed meanwhile is read when it is shown again.
    const again = (): void => {
      if (document.visibilityState !== 'hidden') ferrets.ferretChanged();
    };
    // A list that failed is asked for again by itself: on a quiet machine no change would ever ask, and the line would say "Checking" for good.
    let retry: ReturnType<typeof setTimeout> | undefined;
    const offs = [
      ferrets.subscribe(() => {
        const read = rowsOf(ferrets, connection.daemonId);
        setRows(read);
        clearTimeout(retry);
        if (read === undefined) retry = setTimeout(again, LIST_MIN_MS);
      }),
      client.subscribe?.(FerretsChanged, again),
      client.feed?.subscribeLive(live => {
        if (live) again();
      }),
    ];
    document.addEventListener('visibilitychange', again);
    return () => {
      for (const off of offs) off?.();
      clearTimeout(retry);
      document.removeEventListener('visibilitychange', again);
      ferrets.stop();
      setRows(undefined);
    };
  }, [client, connection, wanted]);
  return useFerretJustAsked(wanted ? client : undefined, rows);
}
