import { createHash, randomUUID } from 'node:crypto';
import {
  type ApiRequest,
  type ApiResponse,
  ApiError,
  errorResponse,
  jsonResponse,
  NoEffectError,
} from '../../contract/http.ts';
import { BodyTooLargeError, MAX_REQUEST_BODY_BYTES } from '../../contract/body.ts';
import {
  isPerson,
  isRefusal,
  keepsAnswer,
  markReplayed,
  ONCE_CODES,
  type OnceStamp,
  outcomeUnknown,
  readRequestId,
  RECONCILE_HEADER,
  REPLAYED_HEADER,
  requestIdReused,
  requireLedger,
} from '../../contract/once.ts';
import type { IdempotentRoute } from '../../contract/route.ts';
import { callerFull, dbFailureResponse } from '../../worker-db/once.ts';
import { isCounterDamaged } from '../../worker-db/protocol.ts';
import { failureResponse } from '../responses.ts';
import { decodeHeld, encodeHeld, type Held, type ReceiptDb, receiptTrouble } from './receipts-db.ts';

/**
 * EXACTLY-ONCE MUTATING ROUTES (CORE-6b, one model in CORE-6d; the rule set is `contract/once.ts`). The dispatcher hands
 * every call to an `idempotent` route to {@link ExactlyOnce.serve}, which reads the client's `x-fy-request-id` and then:
 *
 * - `via: 'store'`: hands the id and the request digest to the handler as `call.once`. The handler passes them to its
 *   worker-db store's `mutate`, which checks, writes and records the id in ONE transaction. The kernel keeps no receipt.
 * - `via: 'kernel'`: keeps one receipt per (caller, route, request id) in the kernel's own worker-db store:
 *   - the receipt is written `in-flight` BEFORE the effect and settled after it, so a crash between the two leaves a
 *     receipt that says "may have happened", never none;
 *   - a repeat while the first is running waits up to the route deadline for its answer, then `409 in_flight`;
 *   - a repeat after a restart found the first `in-flight` is `409 outcome_unknown`: the route is NEVER run again, and the
 *     client reads the route's declared `reconcile` route instead of sending a new id;
 *   - a repeat of a call that SUCCEEDED but whose answer was too big to keep is the success again without the answer;
 *   - the same id with another body, path or query is `422 request_id_reused`, and says nothing of the first;
 *   - only a 2xx answer or an outcome-unknown is kept: a 4xx refusal releases the id (the 4xx rule).
 * - another caller's id is another key: it can neither read nor block this caller's answer.
 *
 * Every call touching the receipt store is asynchronous and bounded (a worker deadline); the main thread only hashes.
 */
/** How long a repeat waits for the first attempt's answer. */
const ROUTE_DEADLINE_MS = 30_000;
const DEFAULT_WINDOW_HOURS = 24;
/** The most body bytes of one kept answer; a bigger success is kept as `unkept` (the client reconciles). */
export const MAX_ANSWER_BYTES = 200 * 1024;
/** The receipt sweep (the store's own 7-day chunked one) runs this often. */
const SWEEP_EVERY_MS = 60 * 60 * 1000;
/** The doctor warns when the receipt file passes this many bytes. */
const RECEIPT_FILE_WARN_BYTES = 1024 * 1024 * 1024;

export interface ExactlyOnceOptions {
  /** The receipt store, opened on first use (a worker): it throws the damaged-file sentence's error when it cannot open. */
  readonly db: () => Promise<ReceiptDb>;
  readonly nowMs: () => number;
  /** A timer that can be cancelled; its callback runs once. */
  readonly after: (ms: number, fn: () => void) => () => void;
  readonly deadlineMs?: number;
  /** Told the cause (once per distinct cause) when the receipt store cannot be opened: the host logs it. */
  readonly troubled?: (cause: string) => void;
}

export interface OnceInput {
  readonly request: ApiRequest;
  /** The route as declared: `METHOD template`. */
  readonly route: string;
  /** Who sent it: stable, derived from the credential and never from a header (`callerOf`). */
  readonly caller: string;
  readonly idempotent: IdempotentRoute;
}

type Outcome =
  | { readonly kind: 'answered'; readonly response: ApiResponse }
  | { readonly kind: 'unknown' }
  /** The id was already used for another request: a waiting repeat of THIS call's body mismatches that row too (422). */
  | { readonly kind: 'reused' }
  /** The first attempt succeeded and its answer was not kept. */
  | { readonly kind: 'unkept'; readonly status: number }
  /** The first attempt certainly did nothing: a waiting repeat is a first attempt itself. */
  | { readonly kind: 'released' };

/** One call a repeat can wait for. */
interface Running {
  readonly fingerprint: string;
  readonly settled: Promise<Outcome>;
}

/** The request with its body read ONCE (bounded), so the fingerprint and the handler see the same bytes. */
async function withBody(request: ApiRequest): Promise<{ request: ApiRequest; text: string }> {
  const text = await request.text(MAX_REQUEST_BODY_BYTES);
  const size = Buffer.byteLength(text);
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

/**
 * What makes two calls the SAME request: the concrete path, the query and the RAW body bytes. The body is hashed as it
 * came (sha256 streams at ~1 GB/s): it is never parsed or re-spelled, so a body as big as the wire allows costs the main
 * thread a hash and nothing else. A client's resend is the same bytes, so canonicalising would buy nothing.
 */
function fingerprintOf(request: ApiRequest, text: string): string {
  const query = [...request.query]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, values]) => [key, [...values]]);
  return createHash('sha256')
    .update(JSON.stringify([request.method, request.path, query]))
    .update('\n')
    .update(text)
    .digest('hex');
}

function kept(response: ApiResponse): Extract<Held, { s: 'done' }> | undefined {
  // An answer a final check may still change (`late`), binary, compressed or too big is not kept: its repeat reconciles.
  if (response.late !== undefined || response.bytes !== undefined || response.gzip !== undefined) return undefined;
  if (response.body.length > MAX_ANSWER_BYTES) return undefined;
  return { s: 'done', until: 0, status: response.status, headers: [...response.headers], body: response.body };
}

/** A repeat of a success whose answer was not kept: done, marked, and the read that shows it. */
const unkept = (status: number, reconcile: string): ApiResponse =>
  jsonResponse(
    {
      replayed: true,
      answerKept: false,
      reconcile,
      note: `this request already succeeded; its answer was too big to keep, so read ${reconcile} to see it`,
    },
    status,
    { [REPLAYED_HEADER]: 'true', [RECONCILE_HEADER]: reconcile },
  );

const replayed = (held: Extract<Held, { s: 'done' }>): ApiResponse =>
  markReplayed({ status: held.status, headers: new Map(held.headers), body: held.body });

/** What a begin found. */
type Begun =
  | { readonly kind: 'new' }
  | { readonly kind: 'held'; readonly held: Held }
  | { readonly kind: 'mismatch' }
  | { readonly kind: 'refused'; readonly response: ApiResponse };

export class ExactlyOnce {
  readonly #options: ExactlyOnceOptions;
  readonly #running = new Map<string, Running>();
  #trouble: string | undefined;
  #troubleSaid: string | undefined;
  #countersSaid: string | undefined;
  #db: Promise<ReceiptDb> | undefined;
  #stopSweeping: (() => void) | undefined;
  #closed = false;
  #fileBytes = 0;

  constructor(options: ExactlyOnceOptions) {
    this.#options = options;
  }

  /** Why the receipt store cannot be used right now (what the doctor says), or `undefined` while it can. */
  get trouble(): string | undefined {
    return this.#trouble;
  }

  /**
   * Opens the store now (the host calls it at boot, without waiting), so a receipt file this daemon cannot use is said at start
   * (logged once, a doctor line) instead of on the first answer. It also starts the hourly sweep.
   */
  async warm(): Promise<void> {
    const db = await this.#store();
    if (db === undefined) return;
    await this.#measure(db);
    const sweep = (): void => {
      if (this.#closed) return;
      this.#stopSweeping = this.#options.after(SWEEP_EVERY_MS, () => {
        void this.#sweep().finally(sweep);
      });
    };
    sweep();
  }

  /** A line for the doctor when the receipt file is bigger than it should be, else `undefined`. */
  get warning(): string | undefined {
    return this.#fileBytes > RECEIPT_FILE_WARN_BYTES
      ? `the receipt file holds ${Math.round(this.#fileBytes / 1024 / 1024)} MiB (over ${RECEIPT_FILE_WARN_BYTES / 1024 / 1024} MiB): some caller is sending many request ids; they age out after 7 days`
      : undefined;
  }

  /**
   * A sentence when this caller holds a request that was begun and not settled (an `in-flight` or `unknown` receipt still inside
   * its window), else `undefined`. One indexed read by caller, bounded by the per-caller cap. A store that cannot be read (or a
   * receipt that cannot be parsed) answers with a sentence too: retention's purge never guesses.
   */
  async unsettled(caller: string): Promise<string | undefined> {
    const db = await this.#store();
    if (db === undefined) return 'the receipt store cannot be read';
    const rows = await db.read<{ one: number }>(
      `SELECT 1 AS one FROM requests WHERE caller = ? AND json_extract(result, '$.s') IN ('in-flight', 'unknown')
         AND json_extract(result, '$.until') > ? LIMIT 1`,
      [caller, this.#options.nowMs()],
    );
    if (!rows.ok) return 'the receipt store cannot be read';
    return rows.value.length > 0 ? 'a request of it was begun and never settled' : undefined;
  }

  /** Stops the sweep timer; the host closes the store itself. */
  close(): void {
    this.#closed = true;
    this.#stopSweeping?.();
  }

  async #sweep(): Promise<void> {
    const db = await this.#store();
    if (db === undefined) return;
    await db.sweep().catch(() => undefined);
    await this.#measure(db);
    await this.#checkCounters(db);
  }

  /** A running total some other writer damaged is skipped by the sweep and refuses its caller's new ids: say so once. */
  async #checkCounters(db: ReceiptDb): Promise<void> {
    const found = await db.read<{ n: number }>(
      "SELECT count(*) AS n FROM (SELECT 1 FROM meta WHERE key LIKE 'held' || char(10) || '%' AND (json_valid(value) = 0 OR json_type(value, '$.r') IS NOT 'integer' OR json_type(value, '$.b') IS NOT 'integer' OR json_extract(value, '$.r') < 0 OR json_extract(value, '$.b') < 0) LIMIT 1)",
    );
    const sentence =
      "the receipt store holds a damaged per-caller counter: that caller's new request ids are refused until it ages out of its window; the sweep skips it and carries on for everyone else";
    if (found.ok && (found.value[0]?.n ?? 0) > 0 && this.#countersSaid !== sentence) {
      this.#countersSaid = sentence;
      this.#options.troubled?.(sentence);
    }
  }

  async #measure(db: ReceiptDb): Promise<void> {
    const size = await db.read<{ bytes: number }>(
      'SELECT (SELECT page_count FROM pragma_page_count()) * (SELECT page_size FROM pragma_page_size()) AS bytes',
    );
    if (size.ok) this.#fileBytes = size.value[0]?.bytes ?? 0;
  }

  /** The open store, or `undefined` after saying why not (once per cause); a failed open is tried again by the next call. */
  async #store(): Promise<ReceiptDb | undefined> {
    this.#db ??= this.#options.db();
    try {
      const db = await this.#db;
      this.#trouble = undefined;
      return db;
    } catch (error) {
      this.#db = undefined;
      const cause = receiptTrouble(error);
      this.#trouble = cause;
      if (this.#troubleSaid !== cause) {
        this.#troubleSaid = cause;
        this.#options.troubled?.(cause);
      }
      return undefined;
    }
  }

  #unavailable(): ApiResponse {
    return {
      ...errorResponse(
        503,
        `this daemon cannot keep a receipt, so it makes no change. ${this.#trouble ?? 'The receipt store did not answer.'}`,
        ONCE_CODES.unavailable,
      ),
      noEffect: true,
    };
  }

  /**
   * Runs one call to an `idempotent` route under the one model. `effect` is the ONLY thing that runs the handler; a `store`
   * route's handler gets the stamp to hand its own transaction, a `kernel` route's gets none.
   */
  async serve(
    input: OnceInput,
    effect: (request: ApiRequest, once: OnceStamp | undefined) => Promise<ApiResponse>,
  ): Promise<ApiResponse> {
    const id = readRequestId(input.request);
    if (!id.ok) return id.response;
    let body: Awaited<ReturnType<typeof withBody>>;
    try {
      body = await withBody(input.request);
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error.status, error.message, error.code);
      throw error;
    }
    const digest = fingerprintOf(input.request, body.text);
    if (input.idempotent.via === 'store') {
      const once = { caller: input.caller, requestId: id.id, digest };
      return requireLedger(await effect(body.request, once), once, input.route);
    }
    return await this.#kernel(input, id.id, body, digest, request => effect(request, undefined));
  }

  /** The `via: 'kernel'` model: the kernel's own receipt in its own worker store. */
  async #kernel(
    input: OnceInput,
    given: string,
    body: { request: ApiRequest; text: string },
    fingerprint: string,
    execute: (request: ApiRequest) => Promise<ApiResponse>,
  ): Promise<ApiResponse> {
    const { reconcile } = input.idempotent;
    const key = `${input.caller}\n${input.route}\n${given}`;
    // The long window is a person's (an owner answering days later); every other caller keeps the default.
    const asked = input.idempotent.windowHours ?? DEFAULT_WINDOW_HOURS;
    const windowMs = (isPerson(input.caller) ? asked : Math.min(asked, DEFAULT_WINDOW_HOURS)) * 3_600_000;
    const running = this.#running.get(key);
    if (running !== undefined) {
      if (running.fingerprint !== fingerprint) return requestIdReused();
      const waited = await this.#wait(running, reconcile);
      return waited === 'again' ? await this.#kernel(input, given, body, fingerprint, execute) : waited;
    }
    // Claim the key BEFORE any await, so a concurrent repeat waits for this call instead of racing its begin.
    let finish: (outcome: Outcome) => void = () => undefined;
    this.#running.set(key, {
      fingerprint,
      settled: new Promise<Outcome>(resolve => {
        finish = resolve;
      }),
    });
    const recordId = `${input.route}\n${given}`;
    try {
      const db = await this.#store();
      if (db === undefined) {
        finish({ kind: 'released' });
        return this.#unavailable();
      }
      const begun = await this.#begin(db, input.caller, recordId, fingerprint, windowMs, reconcile);
      switch (begun.kind) {
        case 'refused':
          finish({ kind: 'released' });
          return begun.response;
        case 'mismatch':
          finish({ kind: 'reused' });
          return requestIdReused();
        case 'held': {
          const held = begun.held;
          if (held.s === 'done') {
            const response = replayed(held);
            finish({ kind: 'answered', response });
            return response;
          }
          if (held.s === 'unkept') {
            finish({ kind: 'unkept', status: held.status });
            return unkept(held.status, reconcile);
          }
          // `in-flight` with nobody running it here: the home lock forbids another process, so its effect is not known.
          finish({ kind: 'unknown' });
          return outcomeUnknown(reconcile);
        }
        case 'new':
          break;
      }
      return await this.#execute(db, input.caller, recordId, fingerprint, windowMs, body.request, execute, finish);
    } finally {
      this.#running.delete(key);
      finish({ kind: 'unknown' });
    }
  }

  /** Writes the `in-flight` row. An expired row of the same key is forgotten first, so an id is reusable after its window. */
  async #begin(
    db: ReceiptDb,
    caller: string,
    recordId: string,
    digest: string,
    windowMs: number,
    reconcile: string,
  ): Promise<Begun> {
    for (let attempt = 0; ; attempt++) {
      const now = this.#options.nowMs();
      // The nonce makes this attempt's row recognisable: only it may be released if the answer is lost.
      const mine = encodeHeld({ s: 'in-flight', until: now + windowMs, n: randomUUID() });
      const stamp = { caller, requestId: recordId, digest, result: mine };
      const wrote = await db.mutate({ request: stamp, statements: [] });
      if (wrote.ok) {
        if (!wrote.value.replayed) return { kind: 'new' };
        const held = decodeHeld(wrote.value.result);
        if (held.until <= now && attempt === 0) {
          await db.settle(caller, recordId, digest, null);
          continue;
        }
        return { kind: 'held', held };
      }
      const failure = wrote.error;
      if (failure.kind === 'conflict') {
        // Another request holds this id: it still counts only inside its own window.
        const row = await db.read<{ result: string }>(
          'SELECT result FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
          [caller, recordId],
        );
        const other = row.ok ? row.value[0] : undefined;
        if (attempt === 0 && other !== undefined && decodeHeld(other.result).until <= now) {
          await db.settle(caller, recordId, undefined, null);
          continue;
        }
        return { kind: 'mismatch' };
      }
      if (failure.kind === 'caller-full') return { kind: 'refused', response: callerFull(failure) };
      // A damaged counter refuses THIS caller's new ids with its own sentence; the store itself is fine, so no doctor trouble.
      if (isCounterDamaged(failure)) return { kind: 'refused', response: dbFailureResponse(failure, reconcile) };
      this.#trouble = `the receipt store did not answer (${failure.kind}).`;
      if (failure.kind === 'timeout') {
        // A timeout may have committed the `in-flight` row even though no answer came, so "no effect" would be a false claim and
        // the row would stick as unknown for the whole window. Release it once, but ONLY while the row still says exactly what
        // THIS attempt wrote (its nonce): a repeat's begin that merely replayed an older done / in-flight / unknown / unkept row
        // never matches, so that row (and the effect it records) is never forgotten. Then say what is true: the handler never
        // ran, but the receipt store did not answer, so read the reconcile route.
        await db.settle(caller, recordId, digest, null, { only: mine });
        return { kind: 'refused', response: outcomeUnknown(reconcile) };
      }
      return { kind: 'refused', response: this.#unavailable() };
    }
  }

  /** The effect, then the receipt's end state (the 4xx rule: only a 2xx answer or an unknown outcome is kept). */
  async #execute(
    db: ReceiptDb,
    caller: string,
    recordId: string,
    digest: string,
    windowMs: number,
    request: ApiRequest,
    execute: (request: ApiRequest) => Promise<ApiResponse>,
    finish: (outcome: Outcome) => void,
  ): Promise<ApiResponse> {
    const until = this.#options.nowMs() + windowMs;
    const write = (held: Held | null) => db.settle(caller, recordId, digest, held === null ? null : encodeHeld(held));
    /** Ends the receipt, then tells the waiting repeats. A write that fails leaves it `in-flight`, which a repeat reads as unknown. */
    const end = async (held: Held | null, outcome: Outcome): Promise<void> => {
      let ended = await write(held);
      // An answer too big for the store's cap is kept as `unkept`: the effect is known to have worked.
      // (Also an answer that would push the caller over its byte budget: the cap is applied at settle, where the bytes arrive.)
      if (!ended.ok && (ended.error.kind === 'too-large' || ended.error.kind === 'caller-full') && held?.s === 'done')
        ended = await write({ s: 'unkept', until, status: held.status });
      if (!ended.ok && held !== null) ended = await write({ s: 'unknown', until });
      finish(ended.ok ? outcome : { kind: 'unknown' });
    };
    let response: ApiResponse;
    try {
      response = await execute(request);
    } catch (error) {
      if (error instanceof NoEffectError) {
        await end(null, { kind: 'released' });
        throw error;
      }
      // An ordinary refusal (4xx) did nothing, so it is NOT kept: the same id may be sent again once the cause is fixed.
      if (error instanceof ApiError && isRefusal(error.status)) {
        await end(null, { kind: 'released' });
        return failureResponse(error);
      }
      await end({ s: 'unknown', until }, { kind: 'unknown' });
      throw error;
    }
    if (response.noEffect === true || isRefusal(response.status)) {
      await end(null, { kind: 'released' });
      return response;
    }
    if (!keepsAnswer(response.status)) {
      await end({ s: 'unknown', until }, { kind: 'unknown' });
      return response;
    }
    const answer = kept(response);
    if (answer === undefined) {
      // A success whose answer cannot be kept is still a known success: a repeat says so (never "unknown").
      await end({ s: 'unkept', until, status: response.status }, { kind: 'unkept', status: response.status });
      return response;
    }
    await end({ ...answer, until }, { kind: 'answered', response });
    return response;
  }

  /** A repeat of a call that is running here: its answer, `'again'` when it released, or `409 in_flight` at the deadline. */
  async #wait(running: Running, reconcile: string): Promise<ApiResponse | 'again'> {
    let cancel: () => void = () => undefined;
    const late = new Promise<'late'>(resolve => {
      cancel = this.#options.after(this.#options.deadlineMs ?? ROUTE_DEADLINE_MS, () => resolve('late'));
    });
    try {
      const settled = await Promise.race([running.settled, late]);
      if (settled === 'late')
        return errorResponse(409, 'that request is still being applied; try again shortly', ONCE_CODES.inFlight);
      if (settled.kind === 'released') return 'again';
      if (settled.kind === 'unknown') return outcomeUnknown(reconcile);
      if (settled.kind === 'reused') return requestIdReused();
      if (settled.kind === 'unkept') return unkept(settled.status, reconcile);
      return markReplayed(settled.response);
    } finally {
      cancel();
    }
  }
}
