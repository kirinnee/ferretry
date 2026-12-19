import { createHash } from 'node:crypto';
import {
  ApiError,
  type ApiResponse,
  conditionalTag,
  decodeParameter,
  jsonResponse,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  ForeignHistoryListSchema,
  HistoryQuerySchema,
  type KeepRequest,
  KeepRequestSchema,
  KeepResultSchema,
  LinkIdSchema,
  LinkListingSchema,
  LinkPreviewSchema,
  LinkQuerySchema,
} from '../../contract/index.ts';
import { parseBody } from '../reader/lib/http.ts';
import { BadCursor } from './lib/conversation-index.ts';
import type { LinkService } from './lib/service.ts';

type Call = Parameters<RouteHandler>[0];

const QUERY_KEYS = ['source', 'harness', 'q', 'since', 'limit', 'cursor'] as const;
const HISTORY_KEYS = ['harness', 'q', 'limit', 'cursor'] as const;

/** The query string's named keys, left out when empty. */
const rawQuery = (call: Call, keys: readonly string[]): Record<string, string> => {
  const raw: Record<string, string> = {};
  for (const key of keys) {
    const value = queryValue(call.request, key);
    if (value !== undefined && value !== '') raw[key] = value;
  }
  return raw;
};

/** A list is a statement about now but is the same bytes until something changes: a strong tag over the body served, so a poll that finds nothing new is a `304`. */
function conditional(response: ApiResponse, call: Call): ApiResponse {
  const { etag, held } = conditionalTag(
    call.request,
    `"${createHash('sha256').update(response.body).digest('base64url')}"`,
  );
  const headers = new Map(response.headers);
  headers.set('etag', etag);
  if (held) {
    headers.delete('content-type');
    return { status: 304, headers, body: '' };
  }
  return { ...response, headers };
}

/** A page the index will not give for the cursor named is the caller's mistake: a 400, not a 500. */
const paged = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    if (error instanceof BadCursor) throw new ApiError(400, error.message, 'invalid_cursor');
    throw error;
  }
};

/**
 * The links: `fleet.configure` on all (the manifest says so), because a listing reads the owner's own local CLI data (folders
 * and the first words of every conversation) and a keep creates ferrets that can launch an agent. No answer carries a whole
 * transcript or a file path. All `noStore`: a listing is a statement about now.
 */
export function linkRoutes(links: Pick<LinkService, 'list' | 'preview' | 'keep' | 'history' | 'historyEntry'>) {
  const param = (call: Call, name: string): string => {
    const decoded = decodeParameter(call.params.get(name) ?? '');
    if (decoded === undefined || decoded === '')
      throw new ApiError(400, `the ${name} in the path is not usable`, 'invalid_id');
    return decoded;
  };
  return {
    'GET /v1/links/conversations': (async call => {
      const query = LinkQuerySchema.safeParse(rawQuery(call, QUERY_KEYS));
      if (!query.success)
        throw new ApiError(
          400,
          'the conversation search must use source=ferretry|computer|synced, a harness, a q of at most 200 characters, an ISO since and a positive limit of at most 200 and a cursor from the page before',
          'invalid_query',
        );
      return conditional(jsonResponse(LinkListingSchema.parse(await paged(() => links.list(query.data)))), call);
    }) satisfies RouteHandler,

    'GET /v1/links/conversations/:harness/:conversationId/preview': (async call => {
      const harness = param(call, 'harness');
      const id = LinkIdSchema.safeParse(param(call, 'conversationId'));
      if (!id.success) throw new ApiError(400, 'the conversation id is not usable', 'invalid_conversation_id');
      const preview = await links.preview(harness, id.data);
      if (preview === undefined)
        throw new ApiError(404, `that ${harness} conversation is not on this machine`, 'not-found');
      return jsonResponse(LinkPreviewSchema.parse(preview));
    }) satisfies RouteHandler,

    'POST /v1/links/conversations/keep': (async call => {
      const request: KeepRequest = await parseBody(call.request, KeepRequestSchema);
      return jsonResponse(KeepResultSchema.parse(await links.keep(request)));
    }) satisfies RouteHandler,

    /** Read-only foreign history: a separate namespace, so no screen offers resume or send against it. */
    'GET /v1/links/history': (async call => {
      const query = HistoryQuerySchema.safeParse(rawQuery(call, HISTORY_KEYS));
      if (!query.success)
        throw new ApiError(
          400,
          'the history search must use a harness, a q of at most 200 characters, a positive limit of at most 200 and a cursor from the page before',
          'invalid_query',
        );
      return conditional(
        jsonResponse(ForeignHistoryListSchema.parse(await paged(() => links.history(query.data)))),
        call,
      );
    }) satisfies RouteHandler,

    'GET /v1/links/history/:entryId': (async call => {
      const entry = await links.historyEntry(param(call, 'entryId'));
      if (entry === undefined)
        throw new ApiError(404, 'the conversation is unavailable or could not be read', 'not-found');
      return jsonResponse(entry);
    }) satisfies RouteHandler,
  } as const;
}
