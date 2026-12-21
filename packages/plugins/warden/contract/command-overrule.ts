import { policyRef } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const WARDEN_OVERRULED_AUDIT = policyRef('audit', 'warden.command-overruled');
export const CommandOverruleRequestSchema = z.strictObject({ refusal: z.string().uuid() });
const CommandRefusalViewSchema = z.strictObject({
  id: z.string().uuid(),
  ferret: z.string().min(1),
  command: z.string(),
  at: z.number().finite(),
  state: z.enum(['refused', 'masked', 'allowed', 'used', 'pressed', 'expired']),
  until: z.number().finite().optional(),
});
/** The route's answer: the Mailbox's own result for the note, and a plain sentence when it could not be sent. */
export const CommandOverruleAnswerSchema = z.strictObject({
  refusal: z.string().uuid(),
  state: z.literal('allowed'),
  told: z.boolean(),
  /** When the allowance ends (an instant, epoch milliseconds): the app shows it in the owner's own time. */
  until: z.number().finite(),
});
export type CommandOverruleAnswer = z.infer<typeof CommandOverruleAnswerSchema>;
export const CommandRefusalsViewSchema = z.array(CommandRefusalViewSchema);
export type CommandRefusalView = z.infer<typeof CommandRefusalViewSchema>;
