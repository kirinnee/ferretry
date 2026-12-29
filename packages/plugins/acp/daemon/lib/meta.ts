import { z } from 'zod';
import { type AppRef, AppRefSchema, MAX_COUNT, Seq } from '../../contract/index.ts';

/** The `_meta` key every Ferretry extension rides in: namespaced, so no other agent's `_meta` is ever mistaken for ours. */
const META_NS = 'ferretry.dev';

const Count = z.number().min(0).max(MAX_COUNT);

const CompactionSchema = z.looseObject({
  trigger: z.enum(['auto', 'manual', 'overflow']),
  tokensBefore: Count.optional().catch(undefined),
  tokensAfter: Count.optional().catch(undefined),
});
export type CompactionMeta = z.infer<typeof CompactionSchema>;

/**
 * What one `session/update` says in `_meta["ferretry.dev"]`: its position in the agent's own session (`seq`), an MCP App a tool
 * call produced (`app`, only what a chat needs to draw a frame, never the HTML) and a compaction of the agent's context. Every
 * member is optional and a member that does not parse is dropped on its own: an agent that sends none (dsh, OpenCode) reads
 * exactly as it did before.
 */
export interface UpdateMeta {
  readonly seq?: number;
  readonly app?: AppRef;
  readonly compaction?: CompactionMeta;
}

const Namespace = z.looseObject({
  seq: Seq.optional().catch(undefined),
  app: AppRefSchema.optional().catch(undefined),
  compaction: CompactionSchema.optional().catch(undefined),
});

const namespaceOf = (holder: unknown): unknown => {
  if (typeof holder !== 'object' || holder === null) return undefined;
  const meta = (holder as { _meta?: unknown })._meta;
  return typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>)[META_NS] : undefined;
};

/** The extension members of one update. The update's own `_meta` wins; the notification's `params._meta` is read when it has none. */
export function metaOf(params: unknown, update: unknown): UpdateMeta {
  const found = namespaceOf(update) ?? namespaceOf(params);
  const parsed = Namespace.safeParse(found);
  if (!parsed.success) return {};
  const { seq, app, compaction } = parsed.data;
  return {
    ...(seq === undefined ? {} : { seq }),
    ...(app === undefined ? {} : { app }),
    ...(compaction === undefined ? {} : { compaction }),
  };
}

/** The `_meta` of a no that a rule of Ferretry gave, not a person: an agent that reads it tells its model this sentence (ours do). */
export const ruleMeta = (sentence: string): { readonly _meta: Record<string, { readonly rule: string }> } => ({
  _meta: { [META_NS]: { rule: sentence } },
});

/** The `_meta` a resume carries so an agent that numbers its events re-sends only what the runner has not recorded. */
export const resumeMeta = (lastSeq: number): { readonly _meta: Record<string, { readonly lastSeq: number }> } => ({
  _meta: { [META_NS]: { lastSeq } },
});

/** The `_meta` of a no that a person could only give: why, so the agent can go on another way. An agent that does not know it ignores it. */
export const refusedMeta = (refused: string): { readonly _meta: Record<string, { readonly refused: string }> } => ({
  _meta: { [META_NS]: { refused } },
});
