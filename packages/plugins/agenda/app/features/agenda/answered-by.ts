/**
 * WHO ANSWERED: "You answered: …" is true only when the owner did (the host, or a paired device). When a lead ferret answered for the owner the
 * stored reply says so (`reply.by`), and the page says it too: "Answered by <name>: …", or "Answered for you: …" while no name is known.
 */

import { isOwner } from '@ferretry/core-asks/contract/v2';
import type { AgendaRound } from '../../lib/agenda-round.ts';
import type { FerretName } from '../../lib/ferret-names.ts';

/** The words before the colon: what the page says of who gave the answer. */
export const answeredLead = (round: Pick<AgendaRound, 'agenda'>, names: ReadonlyMap<string, FerretName>): string => {
  const by = (round.agenda.rounds.at(-1) as { readonly reply?: { readonly by?: unknown } } | undefined)?.reply?.by;
  if (typeof by !== 'string' || by === '' || isOwner(by)) return 'You answered';
  const name = names.get(by)?.callsign;
  return name === undefined ? 'Answered for you' : `Answered by ${name}`;
};
