/**
 * THE ONE READ OF ONE FERRET'S OWN REQUESTS FOR ITS CHAT (the chat is its only reader): `GET /v1/ferrets/:ferretId/requests`. Each row is a number, a title, when it was raised and whether it
 * waits or how it ended (the daemon's one `requestSaid`). Nothing of what was asked is in it. A row this app cannot read is counted and left out, never half
 * drawn, and a read that fails says nothing: the chat keeps what it last had. A read is QUIET: it never raises a passkey prompt.
 */
import { type FerretRequest, FerretRequestSchema } from '@ferretry/core-asks/contract/v2';
import type { PluginClient } from '@ferretry/kernel/manifest';

export interface ChatRequestRows {
  /** Newest first, as read. */
  readonly requests: readonly FerretRequest[];
  /** More Requests exist than were read (the daemon says no number). */
  readonly more: boolean;
}

export async function readChatRequests(client: Pick<PluginClient, 'call'>, ferret: string): Promise<ChatRequestRows> {
  const raw = (await client.call('GET /v1/ferrets/:ferretId/requests', {
    params: { ferretId: ferret },
    quiet: true,
  })) as { readonly requests?: readonly unknown[]; readonly more?: unknown } | undefined;
  const requests: FerretRequest[] = [];
  for (const each of Array.isArray(raw?.requests) ? raw.requests : []) {
    const parsed = FerretRequestSchema.safeParse(each);
    if (parsed.success) requests.push(parsed.data);
  }
  return { requests, more: raw?.more === true };
}
