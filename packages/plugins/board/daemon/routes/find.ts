import { createHash } from 'node:crypto';
import { ApiError, type ApiResponse, conditionalTag, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import {
  type BoardCountsResponse,
  CountsQuerySchema,
  type CountsQuery,
  type FindDelta,
  type FindPage,
  type FindQuery,
  FindQuerySchema,
  type HistoryPage,
  type HistoryQuery,
  HistoryQuerySchema,
  parseTaskRef,
  type TaskId,
} from '../../contract/index.ts';
import { answer, pathParameter } from './http.ts';

/** The board's Find, counts and history: the reads the app paints from. */
export interface FindSubsystem {
  page(query: FindQuery): Promise<FindPage>;
  delta(query: FindQuery): Promise<FindDelta>;
  counts(query: CountsQuery): Promise<BoardCountsResponse>;
  history(id: TaskId, query: HistoryQuery): Promise<HistoryPage>;
}

type Call = Parameters<RouteHandler>[0];

const FIND_FIELDS = [
  'project',
  'lane',
  'parent',
  'ferrets',
  'ferret',
  'state',
  'kind',
  'prState',
  'activity',
  'visibility',
  'cursor',
  'limit',
  'since',
] as const;
const COUNTS_FIELDS = ['project', 'state', 'kind', 'prState', 'activity', 'visibility', 'ferret'] as const;
const HISTORY_FIELDS = ['before', 'limit'] as const;

/** The query string as the schema's input: a field given empty is a field not given. */
export const queryOf = (call: Call, fields: readonly string[]): Record<string, string> => {
  const input: Record<string, string> = {};
  for (const field of fields) {
    const value = queryValue(call.request, field);
    if (value !== undefined && value !== '') input[field] = value;
  }
  return input;
};

export const refused = (
  what: string,
  error: { readonly issues: readonly { path: PropertyKey[]; message: string }[] },
): never => {
  const issue = error.issues[0];
  throw new ApiError(
    400,
    `the ${what} is not usable: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
    'invalid',
  );
};

/** A strong tag over the exact body served. */
const entityTag = (body: string): string => `"${createHash('sha256').update(body).digest('base64url')}"`;

/**
 * A HELD answer: the tag is a digest of the exact body, so it moves when anything a task says moves (activity going
 * stale with time and an ask changing included), and a device that holds the body asks again for the cost of a header
 * (`304`). A body the daemon builds anyway; what is saved is the bytes on the wire.
 */
export const heldAnswer = (call: Call, built: ApiResponse): ApiResponse => {
  if (built.status !== 200) return built;
  const { etag, held } = conditionalTag(call.request, entityTag(built.body));
  const headers = new Map(built.headers);
  headers.set('etag', etag);
  if (held) {
    headers.delete('content-type');
    return { status: 304, headers, body: '' };
  }
  return { ...built, headers };
};

const taskIdOf = (call: Call): TaskId => {
  const parsed = parseTaskRef(
    pathParameter(call, call.params.get('taskId') === undefined ? 'cardId' : 'taskId', 'task id'),
  );
  if (!parsed.ok) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
  return parsed.value.id;
};

type FindRoutes = {
  readonly [Key in
    | 'GET /v1/board/find'
    | 'GET /v1/board/counts'
    | 'GET /v1/board/tasks/:taskId/history'
    | 'GET /v1/board/cards/:cardId/history']: RouteHandler;
};

/**
 * `GET /v1/board/find`: a page (held, answers an etag) or, with `since`, a delta (never held: its query names a moving
 * version). `GET /v1/board/counts`: held. `GET /v1/board/tasks/:taskId/history`: a child page, never held.
 */
export function findRoutes(find: FindSubsystem): FindRoutes {
  const history: RouteHandler = async call => {
    const id = taskIdOf(call);
    const parsed = HistoryQuerySchema.safeParse(queryOf(call, HISTORY_FIELDS));
    if (!parsed.success) return refused('history query', parsed.error);
    const query = parsed.data as HistoryQuery;
    return await answer(async () => await find.history(id, query));
  };
  return {
    'GET /v1/board/find': async call => {
      const parsed = FindQuerySchema.safeParse(queryOf(call, FIND_FIELDS));
      if (!parsed.success) return refused('find query', parsed.error);
      const query = parsed.data;
      if (query.since !== undefined) return await answer(async () => await find.delta(query));
      return heldAnswer(call, await answer(async () => await find.page(query)));
    },
    'GET /v1/board/counts': async call => {
      const parsed = CountsQuerySchema.safeParse(queryOf(call, COUNTS_FIELDS));
      if (!parsed.success) return refused('counts query', parsed.error);
      const query = parsed.data;
      return heldAnswer(call, await answer(async () => await find.counts(query)));
    },
    'GET /v1/board/tasks/:taskId/history': history,
    'GET /v1/board/cards/:cardId/history': history,
  };
}
