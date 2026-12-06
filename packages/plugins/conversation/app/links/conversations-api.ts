/**
 * The browser's half of continuing a past Claude Code / Codex conversation: the listing the daemon searches over its
 * metadata index, and one conversation's last few exchanges. Picking one is not a call here: the New ferret page starts
 * the ferret with the conversation named.
 *
 * Both are governed (`fleet`), so a surface shows a refusal's sentence. Every answer is parsed: metadata and a short
 * preview, never a whole transcript.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type LinkListing,
  LinkListingSchema,
  type LinkPreview,
  LinkPreviewSchema,
  type LinkQuery,
} from '../../contract/index.ts';
import type { ReadPress } from '@ferretry/app/ui';
import { keptConversationsQuery } from './continue-model.ts';
import { listingQueryParams } from './conversation-picker-model.ts';

/** The most rows the daemon gives a page. */
const KEPT_PAGE = 200;

/** The conversations this machine's harnesses hold, newest first, narrowed by `query` on the daemon. */
export const readLinkableConversations = async (
  client: Pick<PluginClient, 'call'>,
  query: LinkQuery = {},
  press: ReadPress = {},
): Promise<LinkListing> =>
  LinkListingSchema.parse(
    await client.call('GET /v1/links/conversations', { query: listingQueryParams(query), ...press }),
  );

/** Every conversation a ferret keeps, page by page: the join that describes the stopped ferrets needs them all. */
export const readKeptConversations = async (
  client: Pick<PluginClient, 'call'>,
): Promise<Pick<LinkListing, 'conversations' | 'matched' | 'computerListed'>> => {
  const rows = new Map<string, LinkListing['conversations'][number]>();
  let page = await readLinkableConversations(client, keptConversationsQuery(KEPT_PAGE));
  for (;;) {
    for (const row of page.conversations) rows.set(`${row.harness}:${row.id}`, row);
    if (page.next === undefined) break;
    page = await readLinkableConversations(client, keptConversationsQuery(KEPT_PAGE, page.next));
  }
  return { conversations: [...rows.values()], matched: rows.size };
};

/** The last few exchanges of one conversation, cleaned of delivery wrappers, oldest first. */
export const readConversationPreview = async (
  client: Pick<PluginClient, 'call'>,
  harness: string,
  conversationId: string,
): Promise<LinkPreview> =>
  LinkPreviewSchema.parse(
    await client.call('GET /v1/links/conversations/:harness/:conversationId/preview', {
      params: { harness, conversationId },
    }),
  );
