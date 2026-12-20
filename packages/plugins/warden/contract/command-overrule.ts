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
  told: z.boolean().optional(),
});
export const CommandRefusalsViewSchema = z.array(CommandRefusalViewSchema);
export type CommandRefusalView = z.infer<typeof CommandRefusalViewSchema>;
