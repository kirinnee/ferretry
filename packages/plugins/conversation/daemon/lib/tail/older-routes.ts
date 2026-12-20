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
import { afterOf, aroundOf, olderOf, type OlderDeps, wholeOf } from './older.ts';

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
  'unknown-place': 404,
};

const WHOLE = /^(0|[1-9]\d{0,14})$/u;
const IDENTITY = /^[0-9a-f]{16}$/u;
const MAX_ROWS = 50;
const MAX_AROUND = 25;
const MAX_ID = 512;

const invalid = (message: string): ApiError => new ApiError(400, message, 'invalid_query');

/** `<epoch>.<seq>`: the cursor a page gave back. Two whole numbers or nothing. */
function cursorOf(name: string, raw: string): { readonly epoch: number; readonly seq: number } {
  const [epoch = '', seq = '', ...rest] = raw.split('.');
  if (rest.length > 0 || !WHOLE.test(epoch) || !WHOLE.test(seq))
    throw invalid(`query parameter "${name}" must be <epoch>.<seq>, two whole numbers`);
  return { epoch: Number(epoch), seq: Number(seq) };
}

/** A whole-number query parameter within a range, or `fallback` when it is absent. */
function wholeQuery(call: Call, name: string, low: number, high: number, fallback: number): number {
  const raw = queryValue(call.request, name);
  if (raw === undefined) return fallback;
  if (!WHOLE.test(raw) || Number(raw) < low || Number(raw) > high)
    throw invalid(`query parameter "${name}" must be a whole number from ${low} to ${high}`);
  return Number(raw);
}

/** A record id named in the query, or nothing; empty or over-long is a 400. */
function idQuery(call: Call, name: string): string | undefined {
  const id = queryValue(call.request, name);
  if (id !== undefined && (id === '' || id.length > MAX_ID))
    throw invalid(`query parameter "${name}" must be a record id`);
  return id;
}

export function olderRoutes({ reads, exists }: OlderRoutesDeps): {
  readonly rows: RouteHandler;
  readonly row: RouteHandler;
  readonly around: RouteHandler;
} {
  const known = async (call: Call): Promise<string> => {
    const decoded = decodeParameter(call.params.get('ferretId') ?? '');
    if (decoded === undefined || decoded === '')
      throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
    if (!(await exists(decoded).catch(() => false))) throw new ApiError(404, `no ferret ${decoded}`, 'not-found');
    return decoded;
  };
  const failed = (answer: { readonly why: keyof typeof STATUS; readonly sentence: string }): ApiError =>
    new ApiError(STATUS[answer.why], answer.sentence, answer.why);
  return {
    rows: async call => {
      const named = ['before', 'beforeId', 'after', 'afterId'].filter(
        name => queryValue(call.request, name) !== undefined,
      );
      if (named.length > 1)
        throw invalid(`give one of "before", "beforeId", "after" and "afterId", not ${named.join(' and ')}`);
      const before = queryValue(call.request, 'before');
      const after = queryValue(call.request, 'after');
      const beforeId = idQuery(call, 'beforeId');
      const afterId = idQuery(call, 'afterId');
      const max = wholeQuery(call, 'max', 1, MAX_ROWS, MAX_ROWS);
      const up = before === undefined ? undefined : cursorOf('before', before);
      const down = after === undefined ? undefined : cursorOf('after', after);
      const ferret = await known(call);
      // Reading DOWN (`after`, `afterId`) is the mirror image of reading up: the same log and budget, the far side cut.
      if (down !== undefined || afterId !== undefined) {
        const read = await afterOf(reads, ferret, {
          max,
          ...(down === undefined ? {} : { after: down }),
          ...(afterId === undefined ? {} : { afterId }),
        });
        if (!read.ok) throw failed(read);
        return jsonResponse(read.value);
      }
      const answer = await olderOf(reads, ferret, {
        max,
        ...(up === undefined ? {} : { before: up }),
        ...(beforeId === undefined ? {} : { beforeId }),
      });
      if (!answer.ok) throw failed(answer);
      return jsonResponse(answer.value);
    },
    around: async call => {
      const identity = queryValue(call.request, 'identity') ?? '';
      if (!IDENTITY.test(identity))
        throw invalid('query parameter "identity" must be a file identity, 16 hex characters');
      if (queryValue(call.request, 'offset') === undefined)
        throw invalid('query parameter "offset" is the byte a line starts at');
      const offset = wholeQuery(call, 'offset', 0, Number.MAX_SAFE_INTEGER, 0);
      const before = wholeQuery(call, 'before', 1, MAX_AROUND, 10);
      const after = wholeQuery(call, 'after', 0, MAX_AROUND, 10);
      const ferret = await known(call);
      const answer = await aroundOf(reads, ferret, { identity, offset, before, after });
      if (!answer.ok) throw failed(answer);
      return jsonResponse(answer.value);
    },
    row: async call => {
      const ferret = await known(call);
      const recordId = decodeParameter(call.params.get('recordId') ?? '');
      if (recordId === undefined || recordId === '' || recordId.length > MAX_ID)
        throw new ApiError(400, 'the record id in the path is not usable', 'invalid_record_id');
      const answer = await wholeOf(reads, ferret, recordId);
      if (!answer.ok) throw failed(answer);
      return jsonResponse(answer.value);
    },
  };
}
