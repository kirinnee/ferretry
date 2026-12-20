/**
 * SCROLL BACK, the two read-only routes: the rows before a place, and one whole record. They read the Tail's log through
 * Ferrets' port and answer in the chat's own rows. Pure over what is injected, so the composition's guard and read-time mask
 * (every `guard: 'secrets'` route is served inside one `Redaction.read` and masked then: a secret added AFTER a row was
 * stored is masked too) wrap them as they wrap every other conversation read.
 *
 * The ferret must exist BEFORE the host is asked (an unknown or removed one is a 404 and no call is made); who may read it is
 * the route's own descriptor (`fleet.use`, any caller kind), asked by the kernel before the handler runs.
 */
import { ApiError, decodeParameter, jsonResponse, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import type { TailOlderWhy } from '@ferretry/core-ferrets/contract';
import { olderOf, type OlderDeps, wholeOf } from './older.ts';

type Call = Parameters<RouteHandler>[0];

export interface OlderRoutesDeps {
  readonly reads: OlderDeps;
  /** Whether a ferret exists, asked before any read of its log. */
  readonly exists: (ferret: string) => Promise<boolean>;
}

/** The HTTP status each word answers with: the log's own failures are the host's to mend later (503); the rest are the caller's. */
const STATUS: Readonly<Record<TailOlderWhy, number>> = {
  'host-down': 503,
  'host-busy': 503,
  'log-unreadable': 503,
  'masks-unavailable': 503,
  'host-refused': 503,
  'record-too-large': 422,
  'not-on-this-machine': 409,
  'unknown-row': 404,
};

const WHOLE = /^(0|[1-9]\d{0,14})$/u;
const MAX_ROWS = 50;
const MAX_ID = 512;

const invalid = (message: string): ApiError => new ApiError(400, message, 'invalid_query');

/** `<epoch>.<seq>`: the cursor a page gave as `next`. Two whole numbers or nothing. */
function cursorOf(raw: string): { readonly epoch: number; readonly seq: number } {
  const [epoch = '', seq = '', ...rest] = raw.split('.');
  if (rest.length > 0 || !WHOLE.test(epoch) || !WHOLE.test(seq))
    throw invalid('query parameter "before" must be <epoch>.<seq>, two whole numbers');
  return { epoch: Number(epoch), seq: Number(seq) };
}

export function olderRoutes({ reads, exists }: OlderRoutesDeps): {
  readonly rows: RouteHandler;
  readonly row: RouteHandler;
} {
  const known = async (call: Call): Promise<string> => {
    const decoded = decodeParameter(call.params.get('ferretId') ?? '');
    if (decoded === undefined || decoded === '')
      throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
    if (!(await exists(decoded).catch(() => false))) throw new ApiError(404, `no ferret ${decoded}`, 'not-found');
    return decoded;
  };
  return {
    rows: async call => {
      const before = queryValue(call.request, 'before');
      const beforeId = queryValue(call.request, 'beforeId');
      const rawMax = queryValue(call.request, 'max');
      if (before !== undefined && beforeId !== undefined) throw invalid('give "before" or "beforeId", not both');
      if (beforeId !== undefined && (beforeId === '' || beforeId.length > MAX_ID))
        throw invalid('query parameter "beforeId" must be a record id');
      const max = rawMax === undefined ? MAX_ROWS : Number(rawMax);
      if (!Number.isInteger(max) || max < 1 || max > MAX_ROWS)
        throw invalid(`query parameter "max" must be 1 to ${MAX_ROWS}`);
      const cursor = before === undefined ? undefined : cursorOf(before);
      const ferret = await known(call);
      const answer = await olderOf(reads, ferret, {
        max,
        ...(cursor === undefined ? {} : { before: cursor }),
        ...(beforeId === undefined ? {} : { beforeId }),
      });
      if (!answer.ok) throw new ApiError(STATUS[answer.why], answer.sentence, answer.why);
      return jsonResponse(answer.value);
    },
    row: async call => {
      const ferret = await known(call);
      const recordId = decodeParameter(call.params.get('recordId') ?? '');
      if (recordId === undefined || recordId === '' || recordId.length > MAX_ID)
        throw new ApiError(400, 'the record id in the path is not usable', 'invalid_record_id');
      const answer = await wholeOf(reads, ferret, recordId);
      if (!answer.ok) throw new ApiError(STATUS[answer.why], answer.sentence, answer.why);
      return jsonResponse(answer.value);
    },
  };
}
