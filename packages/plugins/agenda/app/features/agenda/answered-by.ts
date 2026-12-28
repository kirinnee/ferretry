/**
 * WHO ANSWERED: "You answered: …" is true only when the owner did (the host, or a paired device). When a lead ferret answered for the owner the
 * stored reply says so (`reply.by`), and the page says it too: "Answered by <name>: …", or "Answered for you: …" while no name is known. A row under Done
 * says the same words (`answeredWord`), and nothing when it was the owner. Never an id.
 */

import { isOwner } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRound } from '../../lib/agenda-round.ts';
import type { FerretName } from '../../lib/ferret-names.ts';

/** A Warden session, by its callsign or its id: one of many, so it is called by its trade. */
const WARDEN = /^warden-/iu;

/** Who answered when it was not the owner, in words; `undefined` when it was him, or nobody did. */
const answeredForHim = (by: unknown, names: ReadonlyMap<string, FerretName>): string | undefined => {
  if (typeof by !== 'string' || by === '' || isOwner(by)) return undefined;
  const name = names.get(by)?.callsign;
  if (WARDEN.test(name ?? by)) return 'Answered by Warden';
  return name === undefined ? 'Answered for you' : `Answered by ${name}`;
};

/** The words before the colon: what the page says of who gave the answer. */
export const answeredLead = (round: Pick<AgendaRound, 'agenda'>, names: ReadonlyMap<string, FerretName>): string =>
  answeredForHim(
    (round.agenda.rounds.at(-1) as { readonly reply?: { readonly by?: unknown } } | undefined)?.reply?.by,
    names,
  ) ?? 'You answered';

/** The same in the quiet line of a row that is over: "answered by <name>", and nothing when it was the owner. */
export const answeredWord = (
  row: Pick<AskRow, 'state' | 'answeredBy'>,
  names: ReadonlyMap<string, FerretName>,
): string | undefined =>
  row.state === 'open' ? undefined : answeredForHim(row.answeredBy, names)?.replace('Answered', 'answered');

/** The same words for a plain item, whose whole ask carries who answered. */
export const answeredByLead = (
  ask: { readonly answeredBy?: string | undefined } | undefined,
  names: ReadonlyMap<string, FerretName>,
): string => answeredForHim(ask?.answeredBy, names) ?? 'You answered';
