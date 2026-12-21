import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, jsonResponse, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import {
  SearchWorkToolInputSchema,
  type WorkSearchQuery,
  WorkRelatedRequestSchema,
  WORK_SEARCH_WIRE_VERSION,
  workSearchBaseShape,
  WorkSearchQuerySchema,
  type WorkRelatedRequest,
  type WorkRelatedResponse,
  type WorkSearchResponse,
} from '../../contract/index.ts';
import { parseBody } from '../reader/lib/http.ts';
import { renderSearch } from './lib/render.ts';
import type { WorkSearchCaller } from './lib/service.ts';

/** One search over cards and asks (docs/work-search.md). `WorkSearchService` satisfies this structurally. */
export interface WorkSearchSubsystem {
  /** `caller` is the ferret asking, when one is: what it may read of the asks applies before anything is matched. */
  search(query: WorkSearchQuery, caller?: WorkSearchCaller): Promise<WorkSearchResponse>;
  related(request: WorkRelatedRequest, caller?: WorkSearchCaller): Promise<WorkRelatedResponse>;
}

const TEXT_FIELDS = ['q', 'kind', 'state', 'project', 'topic', 'cursor'] as const;
const COUNT_FIELDS = ['limit', 'offset', 'v'] as const;

/** The search, from the URL's query string. A field given empty is a field not given. */
// read-scoped: none — reads the query string only; it shows no text
const searchQueryOf = (call: Parameters<RouteHandler>[0]): WorkSearchQuery => {
  const input: Record<string, unknown> = {};
  for (const field of TEXT_FIELDS) {
    const value = queryValue(call.request, field);
    if (value !== undefined && value !== '') input[field] = value;
  }
  for (const flag of ['open', 'all'] as const) {
    const value = queryValue(call.request, flag);
    if (value !== undefined && value !== '') input[flag] = value === 'true' ? true : value === 'false' ? false : value;
  }
  for (const count of COUNT_FIELDS) {
    const value = queryValue(call.request, count);
    if (value !== undefined && value !== '') input[count] = /^[0-9]+$/u.test(value) ? Number(value) : value;
  }
  const parsed = WorkSearchQuerySchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiError(
      400,
      `the search is not usable: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
      'invalid',
    );
  }
  return parsed.data;
};

/**
 * Exactly the grants of the board: `operator`, plus the `fleet` capability (the manifest says so), because an answer
 * names cards and asks and quotes a line of each. The related check is a POST only because a title and an ask do not
 * fit a URL; it reads, never writes.
 */
// read-scoped: none — answers what the service already masked; the route shows no text of its own
export function searchRoute(search: WorkSearchSubsystem): RouteHandler {
  return async call => {
    const query = searchQueryOf(call);
    const answer = await search.search(query, { ferret: ferretOf(call) });
    // A caller that did not ask for the paging metadata (`v=2`) parses the first shape strictly: it gets exactly that.
    return jsonResponse(query.v === WORK_SEARCH_WIRE_VERSION ? answer : workSearchBaseShape(answer));
  };
}

export function relatedRoute(search: WorkSearchSubsystem): RouteHandler {
  return async call =>
    jsonResponse(
      await search.related(await parseBody(call.request, WorkRelatedRequestSchema), { ferret: ferretOf(call) }),
    );
}

/** The `search_work` agent tool: the same search, answered as the lines a model reads, with the hits as data. */
// read-scoped: none — answers what the service already masked; the route shows no text of its own
export function searchWorkTool(search: WorkSearchSubsystem) {
  return async (call: Parameters<typeof ferretOf>[0], input: unknown) => {
    const parsed = SearchWorkToolInputSchema.safeParse(input);
    if (!parsed.success) return { text: 'search_work needs a query of 1 to 200 characters', isError: true };
    const { query, kind, open, state, all } = parsed.data;
    const asked = WorkSearchQuerySchema.safeParse({
      q: query,
      ...(kind === undefined ? {} : { kind }),
      ...(open === true ? { open: true } : {}),
      ...(state === undefined ? {} : { state }),
      ...(all === true ? { all: true } : {}),
    });
    if (!asked.success)
      return { text: `search_work: ${asked.error.issues[0]?.message ?? 'not usable'}`, isError: true };
    const answer = await search.search(asked.data, { ferret: ferretOf(call) });
    return {
      text: renderSearch(query, asked.data.askKind ?? asked.data.kind, answer),
      data: JSON.parse(JSON.stringify(answer)) as never,
    };
  };
}
