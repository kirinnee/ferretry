/**
 * A REQUEST PUT OFF, TAKEN BACK OR PUT AWAY, by the core's own doors (`POST /v1/requests/:id/…`): a Request may be a notice (a login that ended, an
 * approval on the phone), and no agenda door takes those. The lists are read again after, so the row stands where it belongs now.
 */

import type { AskRow } from '../../contract/index.ts';
import { agendaCall, requestIdHeaders } from './agenda-call.ts';
import type { AgendaRuntime } from './agenda-runtime.ts';

/** Later (`until` an instant) or back at once (`null`). */
export const laterRequest = async (runtime: AgendaRuntime, row: AskRow, until: string | null): Promise<void> => {
  await agendaCall(runtime.client, 'POST /v1/requests/:id/later', {
    params: { id: row.id },
    body: { until },
    headers: requestIdHeaders(),
  });
  await runtime.store.refresh(runtime.connection.daemonId, runtime.client);
};

/** Takes a Request the owner has no use for out of the Inbox; the machine refuses any it does not allow this for. */
export const putAwayRequest = async (runtime: AgendaRuntime, row: AskRow): Promise<void> => {
  await agendaCall(runtime.client, 'POST /v1/requests/:id/put-away', {
    params: { id: row.id },
    headers: requestIdHeaders(),
  });
  await runtime.store.refresh(runtime.connection.daemonId, runtime.client);
};
