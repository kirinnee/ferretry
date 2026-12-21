import { SecretNameSchema } from '@ferretry/core-vault/contract';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Names actually handed to a committed direct-token launch. No token values. */
export const McpTokenBindingsFileSchema = z.strictObject({
  format: z.literal(1),
  launches: z.record(
    z.string(),
    z.strictObject({
      launchId: z.string().min(1),
      bindings: z.record(z.string(), SecretNameSchema),
    }),
  ),
});
export type McpTokenBindingsFile = z.infer<typeof McpTokenBindingsFileSchema>;

export const MCP_TOKEN_BINDINGS_STATE = defineState({
  name: 'token-bindings',
  path: 'token-bindings.json',
  store: 'json',
  format: 1,
  maxBytes: 1024 * 1024,
  schema: McpTokenBindingsFileSchema,
});
