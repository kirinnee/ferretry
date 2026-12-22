import { SecretNameSchema } from '@ferretry/core-vault/contract';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Preparation evidence contains names only; current Ferrets launch authority decides which row may answer. */
export const McpTokenBindingEvidenceSchema = z.strictObject({
  ferret: z.string(),
  attempt: z.string(),
  at: z.number().finite(),
  previous: z.string().optional(),
  subject: z.string(),
  bindings: z.record(z.string(), SecretNameSchema),
});
export type McpTokenBindingEvidence = z.infer<typeof McpTokenBindingEvidenceSchema>;
export const McpTokenBindingsFileSchema = z.strictObject({
  format: z.literal(2),
  evidence: z.array(McpTokenBindingEvidenceSchema),
});
export type McpTokenBindingsFile = z.infer<typeof McpTokenBindingsFileSchema>;

export const MCP_TOKEN_BINDINGS_STATE = defineState({
  name: 'token-bindings',
  path: 'token-bindings.json',
  store: 'json',
  format: 2,
  upgrade: {
    none: 'Format 1 commit and promotion claims contain no preparation timestamp or subject, so they cannot be converted to evidence.',
  },
  maxBytes: 1024 * 1024,
  schema: McpTokenBindingsFileSchema,
});
