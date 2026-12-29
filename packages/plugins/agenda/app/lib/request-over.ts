/**
 * HOW A REQUEST THAT LEFT THE LIST ENDED: the machine's own word for it (`GET /v1/requests/ends`), the same an item gets with its Requests, so a list and an
 * item never say two things. `undefined` while it is open, for example one that was only put off, and when the machine cannot say.
 */
import { type ShownRequest, ShownRequestSchema } from '@ferretry/core-asks/contract/v2';
import { type AgendaCall, agendaCall } from './agenda-call.ts';

export const REQUEST_ENDS = 'GET /v1/requests/ends';

export async function readRequestEnd(client: AgendaCall, id: string): Promise<ShownRequest | undefined> {
  const raw = (await agendaCall(client, REQUEST_ENDS, { query: { ids: id }, quiet: true })) as {
    readonly requests?: readonly unknown[];
  } | null;
  for (const each of Array.isArray(raw?.requests) ? raw.requests : []) {
    const read = ShownRequestSchema.safeParse(each);
    if (read.success && read.data.id === id && read.data.ended !== undefined) return read.data;
  }
  return undefined;
}
