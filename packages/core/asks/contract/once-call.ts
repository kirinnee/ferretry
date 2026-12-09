/**
 * HOW A CLIENT ENDS A CALL THAT IS EXACTLY ONCE (CORE-6b). A mutating agenda route keeps one receipt per request id, and says
 * so when a send of the SAME id meets it:
 *
 * - `409 in_flight` — the first attempt is still being applied. The client WAITS and sends the SAME id again;
 * - `409 outcome_unknown` — the first attempt may have happened and the daemon cannot say what it answered (it restarted
 *   mid-answer). The client reads the route's declared `reconcile` read and SHOWS it. It never sends a new id.
 *
 * The one function a client wraps its send in, so the rule is said in one place. `send` must reuse the call's one request id.
 */

/** The two receipt answers a client acts on. */
export type ReceiptSignal = 'in_flight' | 'outcome_unknown';

/** Which receipt answer a failure is, read from its `status` and `code` however the client's error is shaped. */
export function receiptSignalOf(error: unknown): ReceiptSignal | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const fields = error as { readonly status?: unknown; readonly code?: unknown };
  if (fields.status !== 409) return undefined;
  return fields.code === 'in_flight' || fields.code === 'outcome_unknown' ? fields.code : undefined;
}

export type OnceResult<Answer, Reconciled> =
  | { readonly kind: 'done'; readonly answer: Answer }
  /** The daemon said it may have happened: `reconciled` is what its reconcile read shows now. */
  | { readonly kind: 'may-have-applied'; readonly reconciled: Reconciled };

export interface OnceOptions {
  /** How many times a `409 in_flight` is sent again (default 3). */
  readonly retries?: number;
  /** Waits between those sends. The caller's own timer (a contract holds none); a test hands one that does not wait. */
  readonly pause: (ms: number) => Promise<void>;
}

/** Sends once; waits and resends the SAME call on `in_flight`; reads `reconcile` on `outcome_unknown`. Any other failure goes on as it came. */
export async function callOnce<Answer, Reconciled>(
  send: () => Promise<Answer>,
  reconcile: () => Promise<Reconciled>,
  options: OnceOptions,
): Promise<OnceResult<Answer, Reconciled>> {
  const retries = options.retries ?? 3;
  const { pause } = options;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { kind: 'done', answer: await send() };
    } catch (error) {
      const signal = receiptSignalOf(error);
      if (signal === 'in_flight' && attempt < retries) {
        await pause(1_000);
        continue;
      }
      if (signal === 'outcome_unknown') return { kind: 'may-have-applied', reconciled: await reconcile() };
      throw error;
    }
  }
}

/** The sentence that tells a person the answer may have gone through, and what to read. */
export const MAY_HAVE_APPLIED_WORDS =
  'the machine cannot say whether that went through (it may have been applied before it restarted); the board below is what it holds now. Nothing was sent twice.';
