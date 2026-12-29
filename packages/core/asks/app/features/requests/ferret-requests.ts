/**
 * THE READ OF ONE FERRET'S REQUESTS for its chat: `GET /v1/ferrets/:ferretId/requests`. Each is its number, its title, when it was raised and whether it
 * waits or how it ended (the daemon's one `requestSaid`, never words of the app's own). Nothing of what was asked is in it, so a row that cannot be read is
 * counted and left out, never half drawn. A read is QUIET (it never raises a passkey prompt).
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type FerretRequest,
  FerretRequestSchema,
  FerretRequestsSchema,
  type ShownRequest,
  ShownRequestSchema,
} from '../../../contract/v2/index.ts';

type FerretRequestsClient = Pick<PluginClient, 'call'>;

export interface FerretRequestRows {
  /** Newest first. */
  readonly requests: readonly FerretRequest[];
  /** More Requests exist than were read. */
  readonly more: boolean;
  /** Rows this app could not read (a newer or older daemon): counted, never drawn half. */
  readonly unreadable: number;
}

export async function readFerretRequests(client: FerretRequestsClient, ferret: string): Promise<FerretRequestRows> {
  const raw = (await client.call('GET /v1/ferrets/:ferretId/requests', {
    params: { ferretId: ferret },
    quiet: true,
  })) as { readonly requests?: readonly unknown[]; readonly more?: unknown };
  const requests: FerretRequest[] = [];
  let unreadable = 0;
  for (const each of Array.isArray(raw?.requests) ? raw.requests : []) {
    const parsed = FerretRequestSchema.safeParse(each);
    if (parsed.success) requests.push(parsed.data);
    else unreadable += 1;
  }
  return {
    requests,
    more: FerretRequestsSchema.shape.more.safeParse(raw?.more).success && raw?.more === true,
    unreadable,
  };
}

/** How the Requests named by number stand and ended (the owner's read: `GET /v1/requests/ends`), by their numbers, also once they have left every list. */
export async function readRequestEnds(
  client: FerretRequestsClient,
  ids: readonly string[],
): Promise<readonly ShownRequest[]> {
  if (ids.length === 0) return [];
  const raw = (await client.call('GET /v1/requests/ends', { query: { ids: ids.join(',') }, quiet: true })) as {
    readonly requests?: readonly unknown[];
  };
  const rows: ShownRequest[] = [];
  for (const each of Array.isArray(raw?.requests) ? raw.requests : []) {
    const parsed = ShownRequestSchema.safeParse(each);
    if (parsed.success) rows.push(parsed.data);
  }
  return rows;
}
