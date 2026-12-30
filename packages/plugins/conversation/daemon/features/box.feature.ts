import { COMPOSER_DRAFT_MAX_CHARS } from '@ferretry/core-mailbox/contract';
import type { FerretBox } from '../../contract/index.ts';
import { ApiError, jsonResponse, routeTable } from '../seams/api.ts';
import { tryParseSessionId } from '../seams/ferret-id.ts';
import type { ConversationFeature } from './types.ts';

/**
 * THE TEXT IN A FERRET'S OWN MESSAGE BOX. The queue never types beside text it cannot prove to be Ferretry's, so every message waits behind it
 * until somebody sends or clears it. Read once per ask, from the terminal; nothing is pressed and nothing is kept.
 */
export default {
  id: 'box',
  register: ({ ferrets }) => ({
    routes: routeTable([
      {
        method: 'GET',
        path: '/v1/ferrets/:ferretId/box',
        handle: async context => {
          const id = tryParseSessionId(context.params.get('ferretId') ?? '');
          if (id === undefined || (await ferrets.get(id)) === undefined)
            throw new ApiError(404, 'there is no such ferret', 'not-found');
          const seen = await (await ferrets.harness?.(id))?.observe?.();
          const pane = seen?.ok === true ? seen.value : undefined;
          // A dialog is answered, not cleared; what Codex holds until its start is over goes off by itself.
          const readable =
            pane !== undefined &&
            pane.alive &&
            !pane.dead &&
            pane.blockingPrompt === undefined &&
            pane.startupParked !== true;
          const text = readable ? pane.draft : undefined;
          const shown = text !== undefined && text.trim() !== '' && text.length <= COMPOSER_DRAFT_MAX_CHARS;
          return jsonResponse((shown ? { text } : {}) satisfies FerretBox);
        },
      },
    ]),
  }),
} satisfies ConversationFeature;
