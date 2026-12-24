/**
 * THE DISPATCHER'S INTENT a task may carry inside its `work` block (Work 5.0): what the planner decided to do, how a refusal waits on one
 * fact, and how an intent ended. Its own file so the words of the dispatcher and the words of a task's spec do not share a file.
 */
import { z } from 'zod';
import { NonNegativeIntegerSchema, PositiveIntegerSchema } from '@ferretry/std';
import { BoardInstantSchema } from './refs.ts';

/** What a dispatcher intent does: launch a helper, hand a unit's next step to its idle agent, hand a parent to its lead, stop what a failed task still holds, or start its rounds. */
export const WorkIntentKindSchema = z.enum(['start', 'continue', 'lead', 'stop', 'rounds']);
export type WorkIntentKind = z.infer<typeof WorkIntentKindSchema>;

/** The fact a refusal waits on: it is read as a wait that takes no place until THAT fact changes (or the config digest moves). */
export const WorkRefusalCodeSchema = z.enum([
  'no-lead',
  'no-folder',
  'no-authority',
  'start-refused',
  'rounds-later',
  'rounds-lead',
  'rounds-ask',
]);
export type WorkRefusalCode = z.infer<typeof WorkRefusalCodeSchema>;

/** How an intent ended. A terminal outcome is never reopened: the next intent has the next id. */
export const WorkIntentOutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('done') }),
  z.strictObject({ kind: z.literal('cancelled'), why: z.string().min(1) }),
  z.strictObject({ kind: z.literal('gave-up'), why: z.string().min(1) }),
  /** `after` is the seq of the last history event when the refusal was written: a later move by a person clears it. */
  z.strictObject({
    kind: z.literal('refused'),
    code: WorkRefusalCodeSchema,
    why: z.string().min(1),
    after: NonNegativeIntegerSchema,
    /** When a `rounds-later` is looked at again. */
    until: BoardInstantSchema.optional(),
  }),
]);
export type WorkIntentOutcome = z.infer<typeof WorkIntentOutcomeSchema>;

/**
 * ONE durable per-task intent: what the dispatcher has decided to do, committed in the planner's own revision-guarded write (or the
 * deadline sweep's fail), against the config it read. `key` is the one identity of every effect it makes (the start's request id, the
 * hand-over's send id); `ferret` is the carrier, lead or holder it concerns; `attempt` and `nextAt` only pace the reconciler (the
 * Mailbox owns a send's own attempts). No other row names an effect.
 */
export const WorkIntentSchema = z.strictObject({
  id: NonNegativeIntegerSchema,
  kind: WorkIntentKindSchema,
  key: z.string().min(1),
  ferret: z.string().min(1).optional(),
  /** The version of the plan a `rounds` intent starts. */
  version: PositiveIntegerSchema.optional(),
  /** The digest of the work config (the switch and the caps) the decision read: a moved digest cancels the intent. */
  config: z.string().min(1),
  attempt: NonNegativeIntegerSchema,
  nextAt: BoardInstantSchema.optional(),
  outcome: WorkIntentOutcomeSchema.optional(),
});
export type WorkIntent = z.infer<typeof WorkIntentSchema>;
