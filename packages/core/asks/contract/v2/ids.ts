import type { Brand } from '@ferretry/std';
import { z } from 'zod';

/**
 * A request id: 1 to 128 letters, digits and `_ . : -` (the same shape the kernel's exactly-once receipts accept). v2 owns
 * it: the v1 `request-id.ts` it came from is gone from the base (kernel exactly-once routes, CORE-6b).
 */
export const RequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{1,128}$/u, 'a request id is 1 to 128 letters, digits, and _ . : -');

/**
 * An ask's id in AsksApi v2: `A12`, unique on the whole machine (PLAN §1 rule 2). It is the only thing a call needs to
 * name an ask, so a reader never needs a session or a ferret to resolve `^A12`.
 */
export type AskId = Brand<string, 'AskId'>;
export const AskIdSchema = z
  .string()
  .regex(/^A[1-9][0-9]{0,14}$/u, 'an ask id is A and a number')
  .transform(value => value as AskId);

/** What a raise returns and every later call names: the ask's id. */
export type AskRef = AskId;

/** `A12` → `^A12`: how the ask is cited in text (the reference grammar's sigil). */
export const askRefText = (id: AskId): string => `^${id}`;

/**
 * An escalation key (PLAN §4): a raise that carries one is made ONCE, however many requests ask for it. A loop's trouble
 * is `(loop, fail class, streak start)`, a task gate `(task, gate, entry seq)`; the owner of the key composes it.
 */
export const RaiseKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9:_./-]{0,191}$/u, 'a raise key is 1 to 192 characters');
export type RaiseKey = z.infer<typeof RaiseKeySchema>;

/**
 * What every mutation carries (PLAN §4): the caller's request id, minted once per act and reused on every retry. The
 * caller is part of what an id means: the same id from another caller is another request. `by` is the transport's
 * decision (a device holder, a plugin id, a ferret), never a claim of the payload; absent, it is the port view's own
 * caller (the plugin that was handed the port).
 */
export const RequestMetaSchema = z.strictObject({
  requestId: RequestIdSchema,
  by: z.string().min(1).max(256).optional(),
});
export type RequestMeta = z.infer<typeof RequestMetaSchema>;

/**
 * A raise's options: the request meta, plus the escalation key and its mode (PLAN §4).
 *
 * - `raiseKey` alone: ONE ask for the key for life. After it closes the key still names that closed ask, and a raise with
 *   it returns it (no new ask, no new wording).
 * - `raiseKey` with `mode: 'standing'`: ONE ask the raiser keeps current. While it is open a raise replaces its wording in
 *   place (same id, version + 1, nothing written when the wording is the same); once it closed, a raise makes a NEW ask,
 *   so a cause that comes back is said again. A standing ask is a notice or a task, never a question.
 */
export const RaiseMetaSchema = RequestMetaSchema.extend({
  raiseKey: RaiseKeySchema.optional(),
  mode: z.literal('standing').optional(),
  /** Only a question that can stand on a ferret's item (`hung.ts`): it is seen there and nowhere else, so while no open item shows it, it is in no list, no chat, no count and no push. */
  onItemOnly: z.literal(true).optional(),
  /** Ferrets above the leading one, nearest first: when none of its own open items shows the thing, one of theirs may (the one the person talks to). */
  alsoOn: z.array(z.string().min(1).max(128)).max(8).optional(),
}).refine(meta => meta.mode === undefined || meta.raiseKey !== undefined, {
  path: ['raiseKey'],
  message: 'a standing raise names its raiseKey',
});
export type RaiseMeta = z.infer<typeof RaiseMetaSchema>;

/**
 * The id the MACHINE AGENDA goes by: the daemon's own ledger for notices that belong to no ferret. No ferret can hold it:
 * sessions are minted by the daemon from `<base36 ms>-<hex>`. Declared here so v2 owns it; the v4 snapshot re-exports it.
 */
export const MACHINE_AGENDA_ID = 'machine-agenda';
