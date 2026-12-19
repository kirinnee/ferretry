/**
 * The browser's half of Gate's linked-host routes (`GET /v1/hosts`, `DELETE /v1/hosts/:id`). Every call takes a client rather
 * than building one, and nothing is cached at module scope: a host list belongs to ONE machine, and one browser can be paired to
 * several. The view carries no key; a revoke is addressed by id.
 */
import { type HostsView, HostsViewSchema } from '@ferretry/core-gate/contract';
import { z } from 'zod';
import type { PairingClient } from './add-device-api.ts';

const HOSTS_PATH = '/v1/hosts';

export async function readLinkedHosts(client: PairingClient): Promise<HostsView> {
  return await client.request(HOSTS_PATH, HostsViewSchema);
}

/** Ends the host's links at once and removes it; answers with the host's id, not the host. */
export async function revokeLinkedHost(client: PairingClient, id: string): Promise<void> {
  await client.request(`${HOSTS_PATH}/${encodeURIComponent(id)}`, z.object({ revoked: z.string() }), {
    method: 'DELETE',
  });
}
