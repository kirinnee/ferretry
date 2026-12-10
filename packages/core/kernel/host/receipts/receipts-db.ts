import { z } from 'zod';
import { defineState } from '../../contract/define.ts';
import type { StoreDamagedError } from '../state/errors.ts';
import type { SettlingWorkerDb } from '../../worker-db/client.ts';

/**
 * THE KERNEL'S RECEIPT DATABASE (CORE-6d): a worker-db store like every other, so a receipt costs the main thread one posted
 * message and never a synchronous sqlite call. A receipt is ONE `requests` row: `caller` = who asked, `request_id` = the route
 * and the client's id, `digest` = the request fingerprint, `result` = {@link Held} (the receipt's state and, for a kept
 * answer, the answer). No table of its own, so the schema hash is the standard one.
 *
 * The per-caller caps ({@link ONCE_CAPS}) and the 7-day sweep are the store's own (`mutate`, `sweep`); a receipt that outlives its
 * window (`until`) is dead weight the next begin removes, and the sweep removes the rest.
 */
export const RECEIPT_FILE_NAME = 'state/kernel/receipts.db';
/** The file of the model this replaces: never opened, converted or deleted by the daemon. */
export const OLD_RECEIPT_FILE_NAME = 'state/kernel/receipts.sqlite';

export const ReceiptsFile = defineState({ name: 'receipts', path: 'receipts.db', store: 'sqlite', format: 1 });

/** The calls the receipts make of their store (a `WorkerDb`, or the in-memory one a test builds). */
export type ReceiptDb = Pick<SettlingWorkerDb, 'mutate' | 'settle' | 'read' | 'sweep'>;

/** What to do about a store that cannot be used: one remedy, said the same way by the 503 and the doctor. */
const RECEIPT_REMEDY =
  `Stop the daemon, move ${RECEIPT_FILE_NAME} (and its -wal and -shm) aside, and start it again. ` +
  `Requests that were in flight then are unknown: read the route's reconcile read to see what they did.`;

/** The sentence for a store that would not open (a damaged file names itself; anything else says why). */
export function receiptTrouble(error: unknown): string {
  const damage = (error as Partial<StoreDamagedError> | null)?.damage;
  return damage === undefined
    ? `${RECEIPT_FILE_NAME} cannot be opened (${error instanceof Error ? error.message : 'unknown error'}). ${RECEIPT_REMEDY}`
    : `${damage.sentence}. ${RECEIPT_REMEDY}`;
}

/** `Held.until` of a row nobody can read: never expires, so it stays unknown. */
const NEVER = Number.MAX_SAFE_INTEGER;

const HeldSchema = z.discriminatedUnion('s', [
  // `n`: the begin's own nonce, so a begin that times out can release THIS row and never one an earlier call left.
  z.object({ s: z.literal('in-flight'), until: z.number(), n: z.string().optional() }),
  z.object({
    s: z.literal('done'),
    until: z.number(),
    status: z.number(),
    headers: z.array(z.tuple([z.string(), z.string()])),
    body: z.string(),
  }),
  z.object({ s: z.literal('unkept'), until: z.number(), status: z.number() }),
  z.object({ s: z.literal('unknown'), until: z.number() }),
]);

/** What a receipt row says: in flight (the effect may be running), done with its answer, done with no answer kept, or unknown. */
export type Held = z.infer<typeof HeldSchema>;

export const encodeHeld = (held: Held): string => JSON.stringify(held);

/** Total: a row that does not parse is `unknown` for good (its effect may have happened), never a crash and never a re-run. */
export function decodeHeld(text: string): Held {
  try {
    const parsed = HeldSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
  } catch {
    // Unreadable: unknown below.
  }
  return { s: 'unknown', until: NEVER };
}

/**
 * What the doctor and `fyd --check` say of the file the previous receipt model left: it is never opened, converted or
 * deleted by the daemon (there is no migration), so a request that was in flight when it was last written is unknown.
 */
export const oldReceiptsSentence = (name: string): string =>
  `${name} is from an older receipt model and is no longer used; delete it. A request that was in flight when this daemon was updated is unknown: read the route's reconcile read to see what it did.`;

/** Where the worker program is (embedded beside the entry in a compiled binary, by its file stem). */
export const RECEIPTS_WORKER_URL = new URL('../kernel-receipts.worker.ts', import.meta.url);
