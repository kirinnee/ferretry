import { createHash } from 'node:crypto';
import { canonicalJson } from '@ferretry/std';
import { type ApiRequest, type ApiResponse, ApiError, errorResponse, NoEffectError } from '../../contract/http.ts';
import { BodyTooLargeError, MAX_REQUEST_BODY_BYTES } from '../../contract/body.ts';
import { failureResponse } from '../responses.ts';
import { type Begun, MAX_ANSWER_BYTES, type ReceiptStore, type StoredAnswer } from './store.ts';

/**
 * EXACTLY-ONCE MUTATING ROUTES (CORE-6b). The dispatcher hands every call to an `idempotent` route that carries
 * `x-fy-request-id` to {@link ExactlyOnce.run}; it keeps one receipt per (caller, route, request id):
 *
 * - the receipt is written `in-flight` BEFORE the effect and finalised after it, so a crash between the two leaves a
 *   receipt that says "may have happened", never none;
 * - a repeat while the first is running waits up to the route deadline for its answer, then `409 in_flight`;
 * - a repeat after a restart found the first `in-flight` is `409 outcome_unknown`: the route is NEVER run again, and the
 *   client reads the route's declared `reconcile` route instead of sending a new id;
 * - the same id with another body, path or query is `422 request_id_reused`, and says nothing of the first;
 * - a refusal that certainly did nothing ({@link NoEffectError}, `ApiResponse.noEffect`) leaves no receipt;
 * - another caller's id is another key: it can neither read nor block this caller's answer.
 *
 * A call to an `idempotent` route WITHOUT an id is refused `400 missing_request_id` (a `noEffect` refusal), for every
 * caller: exactly once is the bar, and an optional id is a silent hole. Every client mints one id per logical call and
 * reuses it on that call's own retries.
 */
const REQUEST_ID_HEADER = 'x-fy-request-id';
/** What an id may be: a client's uuid or token, short. */
const REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;
/** How long a repeat waits for the first attempt's answer. */
const ROUTE_DEADLINE_MS = 30_000;
const DEFAULT_WINDOW_HOURS = 24;
/** Receipts are swept for age every this many new ones (one bounded slice each). */
const SWEEP_EVERY = 1_024;

export const RECEIPT_CODES = {
  inFlight: 'in_flight',
  outcomeUnknown: 'outcome_unknown',
  reused: 'request_id_reused',
  missingId: 'missing_request_id',
  badId: 'invalid_request_id',
  full: 'receipts_full',
  unavailable: 'receipts_unavailable',
} as const;

export interface ExactlyOnceOptions {
  readonly store: () => ReceiptStore;
  readonly nowMs: () => number;
  /** A timer that can be cancelled; its callback runs once. */
  readonly after: (ms: number, fn: () => void) => () => void;
  readonly deadlineMs?: number;
}

export interface OnceInput {
  readonly request: ApiRequest;
  /** The route as declared: `METHOD template`. */
  readonly route: string;
  /** Who sent it: stable, derived from the credential and never from a header ({@link callerOf}). */
  readonly caller: string;
  readonly windowHours: number | undefined;
  /** The reconcile read this route declares, named in `409 outcome_unknown`. */
  readonly reconcile: string;
}

type Outcome =
  | { readonly kind: 'answered'; readonly response: ApiResponse }
  | { readonly kind: 'unknown' }
  /** The first attempt certainly did nothing: a waiting repeat is a first attempt itself. */
  | { readonly kind: 'released' };

/** One call a repeat can wait for. */
interface Running {
  readonly fingerprint: string;
  readonly settled: Promise<Outcome>;
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Who sent a call: the credential Gate put on the call (never a header), else the kernel-stamped session principal. */
export function callerOf(standing: object | undefined, request: ApiRequest): string {
  const credential = (standing as { credential?: Record<string, unknown> } | undefined)?.credential;
  switch (credential?.tokenClass) {
    case 'admin':
      return 'host';
    case 'warden':
      return 'warden';
    case 'connector':
      return `connector:${String(credential.grant)}`;
    case 'ferret':
      return `ferret:${String(credential.ferret)}`;
    case 'device':
      return `device:${String((credential.principal as { holder?: unknown } | undefined)?.holder)}`;
    default:
      return request.principal === undefined
        ? 'anonymous'
        : `${request.principal.kind}:${String(request.principal.holder)}`;
  }
}

/** The request with its body read ONCE (bounded), so the fingerprint and the handler see the same bytes. */
async function withBody(request: ApiRequest): Promise<{ request: ApiRequest; text: string }> {
  const text = await request.text(MAX_REQUEST_BODY_BYTES);
  const size = new TextEncoder().encode(text).byteLength;
  return {
    text,
    request: {
      ...request,
      text: async (limitBytes = Number.POSITIVE_INFINITY) => {
        if (size > limitBytes) throw new BodyTooLargeError(limitBytes);
        return text;
      },
    },
  };
}

/** What makes two calls the SAME request: the concrete path, the query and the body in its one canonical spelling. */
function fingerprintOf(request: ApiRequest, text: string): string {
  const query = [...request.query]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, values]) => [key, [...values]]);
  let body = text;
  try {
    const canonical = canonicalJson(JSON.parse(text));
    if (canonical.ok) body = canonical.text;
  } catch {
    // Not JSON: the bytes are the spelling.
  }
  return sha(JSON.stringify([request.method, request.path, query, body]));
}

function stored(response: ApiResponse): StoredAnswer | undefined {
  // An answer a final check may still change (`late`), binary, compressed or too big is not kept: its repeat reconciles.
  if (response.late !== undefined || response.bytes !== undefined || response.gzip !== undefined) return undefined;
  if (response.body.length > MAX_ANSWER_BYTES) return undefined;
  return { status: response.status, headers: [...response.headers], body: response.body };
}

/**
 * A repeat is the first answer again, marked: the header `x-fy-replayed: true`, and `replayed: true` in a JSON object body
 * (the convention the agenda's own resend answer had), so a client that reads only the body can say "this was already done".
 */
function marked(response: ApiResponse): ApiResponse {
  let body = response.body;
  try {
    const parsed: unknown = JSON.parse(response.body);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
      body = JSON.stringify({ ...(parsed as Record<string, unknown>), replayed: true });
  } catch {
    // Not JSON: the header alone says it.
  }
  return { ...response, body, headers: new Map([...response.headers, ['x-fy-replayed', 'true']]) };
}

const replayed = (answer: StoredAnswer): ApiResponse =>
  marked({ status: answer.status, headers: new Map(answer.headers), body: answer.body });

export class ExactlyOnce {
  readonly #options: ExactlyOnceOptions;
  readonly #running = new Map<string, Running>();
  #sinceSweep = 0;

  constructor(options: ExactlyOnceOptions) {
    this.#options = options;
  }

  /** Runs `execute` at most once for this call's key, or answers what the key already holds. */
  async run(input: OnceInput, execute: (request: ApiRequest) => Promise<ApiResponse>): Promise<ApiResponse> {
    const given = input.request.headers.get(REQUEST_ID_HEADER)?.trim() ?? '';
    if (given === '')
      return {
        ...errorResponse(
          400,
          `this request must carry ${REQUEST_ID_HEADER}: without it a resent request is applied twice`,
          RECEIPT_CODES.missingId,
        ),
        noEffect: true,
      };
    if (!REQUEST_ID.test(given))
      return {
        ...errorResponse(400, `${REQUEST_ID_HEADER} is not a usable request id`, RECEIPT_CODES.badId),
        noEffect: true,
      };
    let body: Awaited<ReturnType<typeof withBody>>;
    try {
      body = await withBody(input.request);
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error.status, error.message, error.code);
      throw error;
    }
    const fingerprint = fingerprintOf(input.request, body.text);
    const key = `${input.caller}\n${input.route}\n${given}`;
    const windowMs = (input.windowHours ?? DEFAULT_WINDOW_HOURS) * 3_600_000;
    const unknown = (): ApiResponse =>
      errorResponse(
        409,
        `the first attempt of this request may have happened and its answer was not kept; read ${input.reconcile} to see, and do not send it again under a new id`,
        RECEIPT_CODES.outcomeUnknown,
        { reconcile: input.reconcile },
      );
    const reused = (): ApiResponse =>
      errorResponse(422, 'that request id was already used for a different request', RECEIPT_CODES.reused);

    const running = this.#running.get(key);
    if (running !== undefined) {
      if (running.fingerprint !== fingerprint) return reused();
      const waited = await this.#wait(running, unknown);
      return waited === 'again' ? await this.run(input, execute) : waited;
    }
    let store: ReceiptStore;
    let begun: Begun;
    try {
      store = this.#options.store();
      begun = store.begin(key, fingerprint, this.#options.nowMs(), windowMs);
    } catch {
      return errorResponse(
        503,
        'this daemon cannot keep a receipt right now, so it makes no change',
        RECEIPT_CODES.unavailable,
      );
    }
    switch (begun.kind) {
      case 'done':
        return replayed(begun.answer);
      case 'unknown':
        return unknown();
      case 'mismatch':
        return reused();
      case 'full':
        return errorResponse(
          503,
          'this daemon holds as many receipts as it may; a new request id is refused until older ones age out',
          RECEIPT_CODES.full,
        );
      case 'in-flight':
        // `in-flight` with nobody running it here: the home lock forbids another process, so its effect is not known.
        return unknown();
      case 'new':
        break;
    }
    if (++this.#sinceSweep >= SWEEP_EVERY) {
      this.#sinceSweep = 0;
      store.sweep(this.#options.nowMs());
    }
    let finish: (outcome: Outcome) => void = () => undefined;
    this.#running.set(key, {
      fingerprint,
      settled: new Promise<Outcome>(resolve => {
        finish = resolve;
      }),
    });
    try {
      let response: ApiResponse;
      try {
        response = await execute(body.request);
      } catch (error) {
        if (error instanceof NoEffectError) {
          this.#settle(finish, { kind: 'released' }, () => store.release(key));
          throw error;
        }
        // An ordinary refusal is the request's own answer: kept, so the same id gets the same refusal again.
        const refusal = error instanceof ApiError && error.status < 500 ? failureResponse(error) : undefined;
        const kept = refusal === undefined ? undefined : stored(refusal);
        if (refusal === undefined || kept === undefined) {
          this.#settle(finish, { kind: 'unknown' }, () => store.markUnknown(key));
          throw error;
        }
        this.#settle(
          finish,
          { kind: 'answered', response: refusal },
          () => store.finalise(key, kept),
          () => store.markUnknown(key),
        );
        return refusal;
      }
      if (response.noEffect === true) {
        this.#settle(finish, { kind: 'released' }, () => store.release(key));
        return response;
      }
      const answer = stored(response);
      if (answer === undefined) {
        this.#settle(finish, { kind: 'unknown' }, () => store.markUnknown(key));
        return response;
      }
      this.#settle(
        finish,
        { kind: 'answered', response },
        () => store.finalise(key, answer),
        () => store.markUnknown(key),
      );
      return response;
    } finally {
      this.#running.delete(key);
      finish({ kind: 'unknown' });
    }
  }

  /**
   * Writes the receipt's end state, then tells the waiting repeats. A write that fails leaves the receipt `in-flight`,
   * which a repeat reads as unknown, so the fallback marks it unknown (and if that fails too the row still says so).
   */
  #settle(finish: (outcome: Outcome) => void, outcome: Outcome, write: () => void, fallback?: () => void): void {
    try {
      write();
      finish(outcome);
    } catch {
      try {
        (fallback ?? write)();
      } catch {
        // The row stays `in-flight`; a repeat finds no runner here and answers outcome_unknown.
      }
      finish({ kind: 'unknown' });
    }
  }

  /** A repeat of a call that is running here: its answer, `'again'` when it released, or `409 in_flight` at the deadline. */
  async #wait(running: Running, unknown: () => ApiResponse): Promise<ApiResponse | 'again'> {
    let cancel: () => void = () => undefined;
    const late = new Promise<'late'>(resolve => {
      cancel = this.#options.after(this.#options.deadlineMs ?? ROUTE_DEADLINE_MS, () => resolve('late'));
    });
    try {
      const settled = await Promise.race([running.settled, late]);
      if (settled === 'late')
        return errorResponse(409, 'that request is still being applied; try again shortly', RECEIPT_CODES.inFlight);
      if (settled.kind === 'released') return 'again';
      if (settled.kind === 'unknown') return unknown();
      return marked(settled.response);
    } finally {
      cancel();
    }
  }
}
