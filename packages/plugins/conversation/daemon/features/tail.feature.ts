import type { FerretId } from '@ferretry/core-ferrets/contract';
import { deviceAudience } from '@ferretry/kernel/contract';
import { tryParseSessionId } from '../seams/ferret-id.ts';
import { olderRoutes } from '../lib/tail/older-routes.ts';
import { conversationSource } from '../lib/tail/source.ts';
import type { ConversationFeature } from './types.ts';

/**
 * A ferret's unified conversation as a Device Sync object (FT-14): `conversation:<ferretId>` on `GET /v1/sync`, served from
 * the Tail mirror's window through Ferrets' synchronous `tailView`. The source keeps no copy and runs no timer, and reads
 * a ferret's tail only while a device follows it. WHO may follow is the kernel's one rule for every sync source (`deviceAudience`:
 * a paired device's session, never a ferret's or the warden's token or the host's admin token, which the read route still admits
 * for itself: this is stricter, and nobody follows Device Sync from the CLI). `fleet.use` and the unlock are the socket's, the
 * same demand the read route makes, asked again by the kernel while the stream is open. Until Ferrets has wired its mirror there is no view, and every object is gone.
 * A daemon that has just started keeps a follower waiting until the first rows of that ferret are in (`tailHost.ready`), instead of calling every conversation gone.
 */
export default {
  id: 'tail',
  register: f => {
    const source = conversationSource({
      tail: ferret => f.ferrets.tailView?.(ferret as FerretId),
      mayRead: (_ferret, request) => deviceAudience(request),
      // Read at each use: until Ferrets has wired its mirror there is no standing, and no tail either.
      host: {
        down: () => f.ferrets.tailHost?.down() === true,
        onDown: listener => f.ferrets.tailHost?.onDown(listener) ?? (() => undefined),
        get ready() {
          const ready = f.ferrets.tailHost?.ready;
          return ready === undefined ? undefined : async (ferret: string) => await ready(ferret as FerretId);
        },
        late: ferret => f.ferrets.tailHost?.late(ferret as FerretId) === true,
      },
    });
    // Scroll back: the rows before the ones the chat holds, and one whole record, from the Tail's log. The ports are read at the
    // moment of use: until Ferrets has wired its mirror there is none, and the answer says the host is not answering.
    const absent = {
      ok: false,
      why: 'host-down',
      sentence: 'The Tail is not wired yet, so older rows cannot be read now. Try again in a moment.',
    } as const;
    const older = olderRoutes({
      redaction: f.kernel.redaction,
      reads: {
        page: async (ferret, before, max) => (await f.ferrets.tailPage?.(ferret as FerretId, before, max)) ?? absent,
        record: async (ferret, recordId) => (await f.ferrets.tailRecord?.(ferret as FerretId, recordId)) ?? absent,
        after: async (ferret, after, max) => (await f.ferrets.tailAfter?.(ferret as FerretId, after, max)) ?? absent,
        around: async (ferret, place, before, after) =>
          (await f.ferrets.tailAround?.(ferret as FerretId, place, before, after)) ?? absent,
        // read-scoped: none — forwards the query to the Tail port and returns what it answers; reads no text
        search: async (ferret, query) => (await f.ferrets.tailSearch?.(ferret as FerretId, query)) ?? absent,
      },
      exists: async ferret => {
        const id = tryParseSessionId(ferret);
        return id !== undefined && (await f.ferrets.get(id)) !== undefined;
      },
    });
    return {
      // These routes build their answer inside their own redaction read and mask BEFORE they clip and count it (the composition's
      // mask comes after the handler, when a cut has already fallen where it fell and the budget is already spent).
      scrubsItsOwnBody: [
        'GET /v1/ferrets/:ferretId/conversation-rows',
        'GET /v1/ferrets/:ferretId/conversation-around',
        'GET /v1/ferrets/:ferretId/conversation-search',
        'GET /v1/ferrets/:ferretId/conversation-rows/:recordId',
      ],
      routes: {
        'GET /v1/ferrets/:ferretId/conversation-rows': older.rows,
        'GET /v1/ferrets/:ferretId/conversation-around': older.around,
        'GET /v1/ferrets/:ferretId/conversation-search': older.search,
        'GET /v1/ferrets/:ferretId/conversation-rows/:recordId': older.row,
      },
      hooks: () => ({ 'sync.objects': () => [{ id: 'conversation', item: source }] }),
    };
  },
} satisfies ConversationFeature;
