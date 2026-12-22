import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** An index of recoverable Asks ids and owner suppressions, both keyed by server and sign-in generation. No queued events. */
export const McpSignInAsksFileSchema = z.strictObject({
  format: z.literal(1),
  open: z.record(z.string(), z.string()),
  suppressed: z.array(z.string()),
  /** One monotonic need counter per server digest. Saved before an automatic withdrawal. */
  sequences: z.record(z.string(), z.number().int().nonnegative().safe()).optional(),
});
export type McpSignInAsksFile = z.infer<typeof McpSignInAsksFileSchema>;
export const EMPTY_MCP_SIGN_IN_ASKS: McpSignInAsksFile = { format: 1, open: {}, suppressed: [] };

export const MCP_SIGN_IN_ASKS_STATE = defineState({
  name: 'sign-in-asks',
  path: 'sign-in-asks.json',
  store: 'json',
  format: 1,
  maxBytes: 1024 * 1024,
  schema: McpSignInAsksFileSchema,
});
