/**
 * THE SPEC WRITES ON THE WIRE (Work wiring E3'): `PUT /v1/board/tasks/:taskId/spec` writes a spec (a new version),
 * `POST .../spec/approve` says yes to it and `POST .../supersede` replaces an approved one after a change of mind.
 *
 * The requests hold only what a CALLER knows: the Markdown and the new words. WHO has to approve, what the spec says about its
 * steps, bound and decisions and which stage follows are read by the daemon from the stored task and the spec text, never from
 * the body (reviewer items A4, A5).
 */
import { z } from 'zod';
import { MAX_WORK_SPEC_BYTES, specBytes } from './work-wire.ts';
import { WorkMoveResponseSchema } from './work-moves.ts';
import { WorkReasonSchema } from './work-events.ts';
import { CardRefSchema } from './refs.ts';
import { APPROVERS } from './work/approval.ts';

/** A spec's Markdown: bounded in bytes and well formed, so what is stored reads back as written. */
export const SpecMarkdownSchema = z
  .string()
  .refine(text => text.trim() !== '', 'a spec has words')
  .refine(text => text.isWellFormed(), 'a spec is Markdown text with no unpaired surrogate characters')
  .refine(text => specBytes(text) <= MAX_WORK_SPEC_BYTES, `a spec is at most ${MAX_WORK_SPEC_BYTES} bytes`);

/** `fy task spec <id> --file f.md`: the whole spec, every time. */
export const WorkSpecRequestSchema = z.strictObject({ markdown: SpecMarkdownSchema });
export type WorkSpecRequest = z.infer<typeof WorkSpecRequestSchema>;

/** `fy task approve <id>`: says yes to the spec the task holds. Nothing else is claimed by the caller. */
export const WorkApproveRequestSchema = z.strictObject({ version: z.number().int().positive().optional() });
export type WorkApproveRequest = z.infer<typeof WorkApproveRequestSchema>;

/** `fy task supersede <id> --words ...`: the owner's new words, and optionally the new spec text. */
export const WorkSupersedeRequestSchema = z.strictObject({
  words: WorkReasonSchema,
  markdown: SpecMarkdownSchema.optional(),
});
export type WorkSupersedeRequest = z.infer<typeof WorkSupersedeRequestSchema>;

/** Where approval stands after a write: said yes (by whom), or waiting for whom. */
export const SPEC_APPROVAL_STATES = ['approved', 'waiting-owner', 'waiting-lead'] as const;

export const WorkApprovalAnswerSchema = z.strictObject({
  state: z.enum(SPEC_APPROVAL_STATES),
  approver: z.enum(APPROVERS),
  /** Which rules fired, in words: "the owner has to approve this" is only useful with its reason. */
  reasons: z.array(z.strictObject({ code: z.string().min(1), text: z.string().min(1) })).max(8),
});
export type WorkApprovalAnswer = z.infer<typeof WorkApprovalAnswerSchema>;

/** The task after a spec write, and where its approval stands (and, for a supersede, who is left to re-triage). */
export const WorkSpecResponseSchema = WorkMoveResponseSchema.extend({
  approval: WorkApprovalAnswerSchema,
  retriage: z.array(CardRefSchema).default([]),
});
export type WorkSpecResponse = z.infer<typeof WorkSpecResponseSchema>;

/** A reader of our own answer: the task under either spelling (`task` on the wire, `card` inside), then the schema. */
export const readWorkSpec = (raw: unknown): WorkSpecResponse => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !('task' in raw) || 'card' in raw)
    return WorkSpecResponseSchema.parse(raw);
  const { task, ...rest } = raw as Record<string, unknown>;
  return WorkSpecResponseSchema.parse({ ...rest, card: task });
};
