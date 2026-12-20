import type { FerretId } from '@ferretry/core-ferrets/contract';
import { deviceAudience } from '@ferretry/kernel/contract';
import { conversationSource } from '../lib/tail/source.ts';
import type { ConversationFeature } from './types.ts';

/**
 * A ferret's unified conversation as a Device Sync object (FT-14): `conversation:<ferretId>` on `GET /v1/sync`, served from
 * the Tail mirror's window through Ferrets' synchronous `tailView`. The source keeps no copy and runs no timer, and reads
 * a ferret's tail only while a device follows it. WHO may follow is the kernel's one rule for every sync source (`deviceAudience`:
 * a paired device's session, never a ferret's or the warden's token or the host's admin token, which the read route still admits
 * for itself: this is stricter, and nobody follows Device Sync from the CLI). `fleet.use` and the unlock are the socket's, the
 * same demand the read route makes, asked again by the kernel while the stream is open. Until Ferrets has wired its mirror there is no view, and every object is gone.
 */
export default {
  id: 'tail',
  register: f => {
    const source = conversationSource({
      tail: ferret => f.ferrets.tailView?.(ferret as FerretId),
      mayRead: (_ferret, request) => deviceAudience(request),
    });
    return { hooks: () => ({ 'sync.objects': () => [{ id: 'conversation', item: source }] }) };
  },
} satisfies ConversationFeature;
