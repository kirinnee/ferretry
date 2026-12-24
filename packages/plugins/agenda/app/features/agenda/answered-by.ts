/**
 * WHO ANSWERED: "You answered: …" is true only when the owner did (the host, or a paired device). When a lead ferret answered for the owner the
 * stored reply says so (`reply.by`), and the page says it too: "Answered by <name>: …", or "Answered for you: …" while no name is known.
 */

import { useEffect, useSyncExternalStore } from 'react';
import type { AgendaRound } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import type { FerretName } from '../../lib/ferret-names.ts';

/** The owner's own acts: the host's admin token, or a paired device (the daemon's `isOwner`, said again here for the one word that differs). */
const isOwnerBy = (by: string): boolean => by === 'host' || by.startsWith('device:');

/** The words before the colon: what the page says of who gave the answer. */
export const answeredLead = (round: Pick<AgendaRound, 'agenda'>, names: ReadonlyMap<string, FerretName>): string => {
  const by = (round.agenda.rounds.at(-1) as { readonly reply?: { readonly by?: unknown } } | undefined)?.reply?.by;
  if (typeof by !== 'string' || by === '' || isOwnerBy(by)) return 'You answered';
  const name = names.get(by)?.callsign;
  return name === undefined ? 'Answered for you' : `Answered by ${name}`;
};

/** {@link answeredLead} for this page: the names are read once, as everywhere. */
export function useAnsweredLead(runtime: AgendaRuntime, round: Pick<AgendaRound, 'agenda'>): string {
  const names = useSyncExternalStore(runtime.names.subscribe, runtime.names.getSnapshot, runtime.names.getSnapshot);
  useEffect(() => {
    void runtime.names.read(runtime.client);
  }, [runtime]);
  return answeredLead(round, names);
}
