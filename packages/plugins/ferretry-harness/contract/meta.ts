import { z } from 'zod';
import { META_NS } from './ids.ts';
import type { AutoMeta } from './auto.ts';
import { AppRefSchema } from './mcp.ts';
import {
  AppCallResponseSchema,
  AppServerSchema,
  ResourcesReadRequestSchema,
  Sha256Schema,
  ToolsCallRequestSchema,
} from './apps.ts';

/**
 * The Ferretry extensions to ACP, all inside `_meta["ferretry.dev"]` (PLAN §1.2). Every one is optional, so an agent that
 * sends none is read as before, and an ACP peer that does not know them ignores them.
 */
/** The largest count or seq any record may carry: the same bound the ACP contract uses (a plugin contract may not import another's; a unit test pins the two equal). */
export const MAX_COUNT = 2 ** 40;
const Seq = z.number().int().min(1).max(MAX_COUNT);
const Count = z.number().int().min(0);

export const COMPACTION_TRIGGERS = ['auto', 'manual', 'overflow'] as const;
export const CompactionMetaSchema = z.strictObject({
  trigger: z.enum(COMPACTION_TRIGGERS),
  tokensBefore: Count.optional(),
  tokensAfter: Count.optional(),
});

export type CompactionMeta = z.infer<typeof CompactionMetaSchema>;

/** On `session/update` (agent → runner): the event's seq; on a `tool_call_update`, the MCP App it produced; on a compaction update, what happened. */
export const UpdateMetaSchema = z.strictObject({
  seq: Seq.optional(),
  app: AppRefSchema.optional(),
  compaction: CompactionMetaSchema.optional(),
});
export type UpdateMeta = z.infer<typeof UpdateMetaSchema>;

/** On `session/resume` (runner → agent): the highest seq the runner recorded; the agent re-emits everything after it. */
export const ResumeMetaSchema = z.strictObject({ lastSeq: z.number().int().min(0) });
export type ResumeMeta = z.infer<typeof ResumeMetaSchema>;

/** On the answer to `session/request_permission` (runner → agent): a rule of Ferretry refused it, not a person, and this is why. */
export const RuleMetaSchema = z.looseObject({ rule: z.string().trim().min(1).max(4_000) });

/** On the answer to `session/request_permission` (runner → agent): why a request could only be denied. */
export const RefusedMetaSchema = z.strictObject({ refused: z.string().min(1).max(300) });

/** The `sessionUpdate` value an agent sends for a compaction (a kind the runner reads from `_meta`, never by guessing). */
export const COMPACTION_UPDATE = 'ferretry_compaction';

/**
 * `_ferretry/app_call` (runner → agent): an app's request the person approved, with the hash of the app it came from and the MCP
 * server that app's record names (the daemon sends both; the agent refuses the call unless that server is the one that served the
 * app, so the server the sheet named is provably the one called). Answered with the masked MCP result.
 */
export const AppCallParamsSchema = z.discriminatedUnion('method', [
  ToolsCallRequestSchema.extend({ sha256: Sha256Schema, server: AppServerSchema }),
  ResourcesReadRequestSchema.extend({ sha256: Sha256Schema, server: AppServerSchema }),
]);
export type AppCallParams = z.infer<typeof AppCallParamsSchema>;

export const AppCallResultSchema = AppCallResponseSchema;
export type AppCallResult = z.infer<typeof AppCallResultSchema>;

/** Reads the Ferretry part of an ACP `_meta`; absent or malformed is `undefined` (an extension never fails a frame). */
export function readMeta<T>(meta: unknown, schema: z.ZodType<T>): T | undefined {
  if (typeof meta !== 'object' || meta === null) return undefined;
  const part = (meta as Record<string, unknown>)[META_NS];
  const parsed = schema.safeParse(part);
  return parsed.success ? parsed.data : undefined;
}

/** Wraps a Ferretry extension as an ACP `_meta`. */
export const metaOf = <T extends UpdateMeta | ResumeMeta | AutoMeta>(value: T): { readonly [META_NS]: T } => ({
  [META_NS]: value,
});
