/**
 * AN AGENDA ANSWERED ON ITS ROW (the Inbox's in-place answer for the objects E7a added): the two actions whose answer needs no
 * words of the owner's. `got-it` is answered "Got it"; a `choice` is answered with the option its writer recommended, which the
 * row calls "Use default". A form, or a choice that names no recommendation, opens its own page. The reply goes through the one
 * answer route Asks owns (`POST /v1/agendas/:id/answer`, exactly once), carrying the etag of the round just read, so a round
 * its writer has since rewritten is refused rather than answered by mistake.
 */

import { z } from 'zod';
import type { AskRow } from '../../contract/index.ts';
import { type AgendaCall, agendaCall, requestIdHeaders } from './agenda-call.ts';
import { AGENDA_ANSWER, AGENDA_ONE } from './agenda-wire.ts';

const CurrentSchema = z.object({
  etag: z.string(),
  action: z.object({ type: z.string(), recommended: z.string().optional() }),
});

/** The words of the button an agenda row offers for its current action, or `undefined` when it needs its own page. */
export const agendaInPlace = (row: AskRow, action: string | undefined): { readonly label: string } | undefined =>
  row.type === 'agenda' && row.state === 'open' && row.waiting === 'owner'
    ? action === 'got-it'
      ? { label: 'Got it' }
      : action === 'choice'
        ? { label: 'Use default' }
        : undefined
    : undefined;

/** Reads the agenda's current round and replies to it with its got-it, or its recommended option. Rejects with the machine's words. */
export const replyToAgenda = async (client: AgendaCall, id: string): Promise<void> => {
  const current = CurrentSchema.parse(await agendaCall(client, AGENDA_ONE, { params: { id } }));
  const { type, recommended } = current.action;
  const reply =
    type === 'got-it'
      ? { type: 'got-it' as const }
      : type === 'choice' && recommended !== undefined
        ? { type: 'choice' as const, choice: recommended }
        : undefined;
  if (reply === undefined) throw new Error('This one needs its own page.');
  await agendaCall(client, AGENDA_ANSWER, {
    params: { id },
    body: { etag: current.etag, reply },
    headers: requestIdHeaders(),
  });
};
