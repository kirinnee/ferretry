import { z } from 'zod';
import { defineEvent } from '@ferretry/kernel/contract';

export const MCP_SCREEN_LIMITS = {
  count: 16,
  bytes: 2 * 1024 * 1024,
  snapshotMs: 10 * 60 * 1000,
  snapshots: 32,
} as const;
export const McpScreenHashSchema = z.string().regex(/^[0-9a-f]{64}$/u);
export const McpScreensChangeSchema = z.union([
  z.strictObject({ serverId: McpScreenHashSchema }),
  z.strictObject({ ferretId: z.string().min(1).max(256) }),
]);
export type McpScreensChange = z.infer<typeof McpScreensChangeSchema>;
export const McpScreensChanged = defineEvent('mcp.screens-changed', McpScreensChangeSchema);
export const McpScreenUriSchema = z.string().min(6).max(2000).startsWith('ui://');
export const McpScreenPinsSchema = z.record(McpScreenUriSchema, McpScreenHashSchema);
export const McpScreenBindingSchema = z.strictObject({
  serverId: McpScreenHashSchema,
  definition: McpScreenHashSchema,
});
export type McpScreenBinding = z.infer<typeof McpScreenBindingSchema>;
export const McpScreenApprovalSchema = z.strictObject({
  definition: McpScreenHashSchema,
  on: z.boolean(),
  pins: McpScreenPinsSchema,
  at: z.iso.datetime({ offset: true }),
});
export const McpScreenSchema = z.strictObject({
  uri: McpScreenUriSchema,
  name: z.string().min(1).max(256),
  html: z.string().max(MCP_SCREEN_LIMITS.bytes),
  sha256: McpScreenHashSchema,
  bytes: z.number().int().min(0).max(MCP_SCREEN_LIMITS.bytes),
  tools: z.array(z.string().min(1).max(200)).max(1000),
  refusal: z.string().max(500).optional(),
});
export type McpScreen = z.infer<typeof McpScreenSchema>;

export const McpScreensReadRequestSchema = z.strictObject({
  id: z.string().min(1).max(256),
  ferretId: z.string().min(1).max(256).optional(),
});
export const McpScreensReviewSchema = z.strictObject({
  id: z.string().min(1).max(256),
  server: z.string().min(1).max(256),
  source: z.string().max(4096),
  digest: McpScreenHashSchema,
  serverId: McpScreenHashSchema,
  snapshot: z.string().uuid(),
  screens: z.array(McpScreenSchema).max(MCP_SCREEN_LIMITS.count),
});
export type McpScreensReview = z.infer<typeof McpScreensReviewSchema>;
export const McpScreensApproveRequestSchema = McpScreensReadRequestSchema.extend({
  snapshot: z.string().uuid(),
  pins: McpScreenPinsSchema,
});
export type McpScreensApproveRequest = z.infer<typeof McpScreensApproveRequestSchema>;
export const McpScreensSwitchRequestSchema = McpScreensReadRequestSchema.extend({ on: z.boolean() });
export const McpScreensStatusRequestSchema = z
  .strictObject({
    id: z.string().min(1).max(256).optional(),
    ferretId: z.string().min(1).max(256).optional(),
  })
  .refine(value => value.id !== undefined || value.ferretId !== undefined);
export const McpScreensStatusSchema = z.strictObject({
  servers: z
    .array(
      z.strictObject({
        server: z.string().min(1).max(256),
        serverId: McpScreenHashSchema,
        revision: z.string().regex(/^[0-9a-f]{16}$/u),
        on: z.boolean(),
        approved: z.boolean(),
        changed: z.boolean().optional(),
      }),
    )
    .max(1000),
});

/** No HTML is returned by this port. The harness hands it the exact bytes it would otherwise serve. */
export interface McpScreenUse {
  readonly ferretId: string;
  readonly server: string;
  readonly serverDigest?: string;
  readonly resourceUri: string;
  readonly sha256: string;
  readonly html: string;
}
export type McpScreenDecision = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };
export const MCP_SCREEN_CHANGED = 'This screen is not the one you approved.';
