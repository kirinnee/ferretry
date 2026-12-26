import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { run as upgradeInputRequests } from './input-requests.upgrade.ts';
import {
  INPUT_MAX_FIELDS,
  INPUT_MAX_SECRET_ROWS,
  InputFieldIdSchema,
  InputTargetSchema,
  secretRowsProblem,
} from './targets.ts';

/**
 * Input requests (today's `protocol/src/lib/input-request.ts`): a card asking the owner to type a value into a target.
 * The card is an ask of kind `input` (raise key `vault.input:<request>`); the value goes straight to the target through
 * the `input.targets` adapter and is never stored, logged or returned. The limits are today's.
 */

export const INPUT_PROMPT_MAX_LENGTH = 280;
export const INPUT_DEFAULT_EXPIRY_SECONDS = 600;
export const INPUT_MAX_EXPIRY_SECONDS = 3_600;
export const INPUT_DEFAULT_REDACTION_SECONDS = 600;
export const INPUT_MAX_REDACTION_SECONDS = 3_600;
/** The ceiling of a card's lock seconds and the unsubmitted-password clear window. It is not a read barrier: nothing is quarantined after an answer. */
export const INPUT_QUARANTINE_SECONDS = 120;
/** Submitted browser grant-field cleanup deadline; terminal/unsubmitted windows stay independent. */
export const INPUT_BROWSER_HOLD_SECONDS = 5;
export const INPUT_SHORT_LOCK_SECONDS = 10;
export const INPUT_MAX_PENDING_PER_FERRET = 3;
export const INPUT_MAX_RAISES_PER_HOUR = 20;
export const INPUT_MAX_CHECK_FAILURES = 3;
export const INPUT_MAX_REBINDS = 5;
export const INPUT_MAX_REMOTE_DELIVERIES_PER_HOUR = 30;
export const INPUT_VALUE_MAX_BYTES = 1_024;
export const INPUT_PAD_BUCKET_BYTES = 256;

export const InputRequestIdSchema = z.string().regex(/^[0-9a-f]{32}$/u, 'a 128-bit hex id');
export type InputRequestId = z.infer<typeof InputRequestIdSchema>;
export const InputDeliveryIdSchema = z.uuid();

/** How careful the card is with each value (today's four). `code` is the only one a ferret may type around (I32). */
export const INPUT_SENSITIVITIES = ['secret', 'private', 'code', 'plain'] as const;
export const InputSensitivitySchema = z.enum(INPUT_SENSITIVITIES);
export type InputSensitivity = z.infer<typeof InputSensitivitySchema>;

const SENSITIVITY_RANK: Readonly<Record<InputSensitivity, number>> = { plain: 0, code: 1, private: 2, secret: 3 };
/** The most careful sensitivity among some fields (today's `strongestSensitivity`). */
export function strongestSensitivity(fields: readonly { readonly sensitivity: InputSensitivity }[]): InputSensitivity {
  return fields.reduce<InputSensitivity>(
    (strongest, field) =>
      SENSITIVITY_RANK[field.sensitivity] > SENSITIVITY_RANK[strongest] ? field.sensitivity : strongest,
    'plain',
  );
}

export const InputRequestStateSchema = z.enum([
  'pending',
  'delivering',
  'delivered',
  'refused',
  'expired',
  'cancelled',
]);
export type InputRequestState = z.infer<typeof InputRequestStateSchema>;

export const INPUT_REASONS = [
  'target_changed',
  'target_gone',
  'insecure_origin',
  'interrupted',
  'outcome_unknown',
  'owner_declined',
  'agent_cancelled',
  'check_failures',
  'expired',
  'copy_gone',
  'taken_over',
] as const;
export const InputReasonSchema = z.enum(INPUT_REASONS);

/** Why a hold (today's lock) lasts as long as it does (today's `INPUT_LOCK_REASONS`). */
export const INPUT_HOLD_REASONS = [
  'hidden-terminal',
  'proven-field',
  'probed-field',
  'code',
  'not-proven',
  'terminal-shows',
  'scripted',
  'steered',
  'not-password-field',
  'first-time',
  'did-not-move-on',
  'until-moved-on',
  'probe-shown',
  'probe-stopped',
] as const;
export const InputHoldReasonSchema = z.enum(INPUT_HOLD_REASONS);
export const InputHoldSchema = z.strictObject({
  seconds: z.number().int().min(1).max(INPUT_QUARANTINE_SECONDS),
  reason: InputHoldReasonSchema,
});

const FieldLabelSchema = z.string().trim().min(1).max(60);

/**
 * WHAT ONE SECRET ROW CAME TO. `saved`: a new secret was written. `replaced`: the owner ticked "replace" and an existing
 * one was overwritten. `not_given`: the owner left the box empty. `refused`: it was not written, and `sentence` says why in a
 * fixed sentence that carries no value and none of the ferret's words. A `saved` or `replaced` row is never written again.
 */
export const SECRET_ROW_STATUSES = ['saved', 'replaced', 'not_given', 'refused'] as const;
export const SecretRowResultSchema = z
  .strictObject({
    id: InputFieldIdSchema,
    status: z.enum(SECRET_ROW_STATUSES),
    sentence: z.string().trim().min(1).max(240).optional(),
  })
  .refine(result => (result.status === 'refused') === (result.sentence !== undefined), {
    message: 'only a refused row says why',
  });
export type SecretRowResult = z.infer<typeof SecretRowResultSchema>;

/** One value a card asks for, as the ferret raises it (today's `InputFieldRaiseSchema`). */
export const InputFieldRaiseSchema = z.strictObject({
  id: InputFieldIdSchema,
  label: FieldLabelSchema.optional(),
  sensitivity: InputSensitivitySchema,
  element: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('selector'), selector: z.string().min(1).max(512) }),
      z.strictObject({ kind: z.literal('ref'), ref: z.string().regex(/^(?:f\d{1,6})?e\d{1,7}$/u) }),
    ])
    .optional(),
});
export type InputFieldRaise = z.infer<typeof InputFieldRaiseSchema>;

export const InputSubmitModeSchema = z.enum(['agent', 'offer-owner', 'owner-default']);

/**
 * Exactly what a ferret may say when it raises a request: nothing in it was observed (today's `InputRaiseSchema`,
 * field for field). `secretHint`, `factor` and `source` are Accounts' ids, carried opaque here (a core contract never
 * imports a plugin's); Accounts parses them and they are only ever HINTS.
 */
export const InputRaiseSchema = z
  .strictObject({
    target: InputTargetSchema,
    prompt: z.string().trim().min(1).max(INPUT_PROMPT_MAX_LENGTH),
    sensitivity: InputSensitivitySchema.optional(),
    fields: z.array(InputFieldRaiseSchema).min(1).max(INPUT_MAX_FIELDS).optional(),
    submit: InputSubmitModeSchema.default('offer-owner'),
    expiresInSeconds: z.number().int().min(30).max(INPUT_MAX_EXPIRY_SECONDS).optional(),
    blocking: z.boolean().optional(),
    /** A follow-up in a multi-step login: the ask it follows (`A12`). */
    chain: z
      .string()
      .regex(/^A[1-9][0-9]*$/u)
      .optional(),
    secretHint: z.string().min(1).max(128).optional(),
    factor: z.string().min(1).max(128).optional(),
    source: z.strictObject({ kind: z.literal('sealed'), name: z.string().min(1).max(64) }).optional(),
  })
  .superRefine((raise, context) => {
    if (raise.target.kind === 'secrets') {
      // The rows ARE the fields of a many-secrets card: nothing else names a value, a sensitivity or a paste.
      if (raise.sensitivity !== undefined || raise.fields !== undefined || raise.source !== undefined)
        context.addIssue({
          code: 'custom',
          message: 'a many-secrets request names its rows in the target, nothing else',
        });
      const problem = secretRowsProblem(raise.target.rows);
      if (problem !== undefined) context.addIssue({ code: 'custom', path: ['target', 'rows'], message: problem });
      return;
    }
    if ((raise.sensitivity === undefined) === (raise.fields === undefined))
      context.addIssue({ code: 'custom', message: 'name the sensitivity of one value, or the fields of several' });
    const ids = (raise.fields ?? []).map(field => field.id);
    if (new Set(ids).size !== ids.length)
      context.addIssue({ code: 'custom', path: ['fields'], message: 'each field needs its own id' });
  });
export type InputRaise = z.infer<typeof InputRaiseSchema>;

/** `state/vault/input-requests/<id>.json`: the request without any value (values are RAM only). */
export const InputRequestRecordSchema = z.strictObject({
  format: z.literal(2),
  id: InputRequestIdSchema,
  ferret: z.string().min(1).max(128),
  raise: InputRaiseSchema,
  state: InputRequestStateSchema,
  reason: InputReasonSchema.optional(),
  /** A many-secrets card: what each row came to so far (statuses only; never a value). It survives a restart. */
  results: z.array(SecretRowResultSchema).max(INPUT_MAX_SECRET_ROWS).optional(),
  raisedAt: InstantSchema,
  expiresAt: InstantSchema,
  /** Producer-owned generation and wording, retained with the request rather than inferred from Asks rows. */
  card: z
    .strictObject({
      id: z.string().regex(/^A[1-9][0-9]*$/u),
      generation: z.number().int().min(0).max(15),
      title: z.string(),
      ask: z.string(),
      blocking: z.boolean(),
    })
    .optional(),
});
export type InputRequestRecord = z.infer<typeof InputRequestRecordSchema>;

export const InputRequestFiles = defineState({
  name: 'input-requests',
  path: 'input-requests/*.json',
  store: 'json',
  format: 2,
  upgrade: { from: 1, run: upgradeInputRequests },
  schema: InputRequestRecordSchema,
  mode: 0o600,
});

/**
 * `state/vault/input-set-requests/<id>.json`: the records of the cards of many secrets, KEPT APART from `input-requests/`.
 * A build that does not know this target kind lists and reads only `input-requests/`, so a home that holds an open card of rows
 * never makes it fail closed on a record it cannot read: such a card is simply not its own (the one-folder promise of the
 * stored shape, owner-ordered MUST 4 of the security read).
 */
export const InputSetFiles = defineState({
  name: 'input-set-requests',
  path: 'input-set-requests/*.json',
  store: 'json',
  format: 2,
  maxBytes: 256 * 1024,
  schema: InputRequestRecordSchema,
  mode: 0o600,
});

/**
 * `state/vault/script-record.json`: WHERE PAGE SCRIPTS RAN on this machine, by host, and when one ran where its origin
 * could not be read (`everywhere`). Times are epoch milliseconds. Host names only, never a page, a value or a URL.
 * It is what a standing sign-in rule is held to across a daemon restart.
 */
export const ScriptRecordSchema = z.strictObject({
  format: z.literal(1),
  everywhere: z.number().int().nonnegative().optional(),
  hosts: z.record(z.string().min(1).max(253), z.number().int().nonnegative()),
});
export type ScriptRecord = z.infer<typeof ScriptRecordSchema>;

export const ScriptRecordFile = defineState({
  name: 'script-record',
  path: 'script-record.json',
  store: 'json',
  format: 1,
  schema: ScriptRecordSchema,
  // A file that cannot be read is read as "a script ran everywhere just now": no standing rule fills until it is repaired.
  onDamaged: { narrower: 'reads as a page script on every place just now, so no standing sign-in rule fills' },
  mode: 0o600,
});

/**
 * Where Vault has read the owner's answers to its own input cards (the cursor of `asks.answers`): ONE record for the
 * machine. Without it an owner's dismissal that landed while Vault was off would be lost; with it each answer is read once,
 * by its `answerId`, across restarts. Holds a position only: never a value, never an answer's words.
 */
export const InputAnswersCursorSchema = z.strictObject({ format: z.literal(1), cursor: z.string().min(1) });

export const InputAnswersCursorFile = defineState({
  name: 'input-answers-cursor',
  path: 'input-answers-cursor.json',
  store: 'json',
  format: 1,
  schema: InputAnswersCursorSchema,
});
