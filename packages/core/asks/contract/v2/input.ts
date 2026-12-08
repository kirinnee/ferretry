import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { AgendaFormFieldSchema } from '../snapshot/agenda.ts';

/** Limits are today's (`contract/index.ts` MAX_ASK_*): v2 changes where asks live, not how long their words may be. */
export const MAX_TITLE = 240;
export const MAX_WHY = 2_048;
export const MAX_CONTEXT = 64_000;
export const MAX_OPTIONS = 12;
export const MAX_OPTION = 120;
export const MAX_OPTION_DETAIL = 240;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/u, 'one line');

/** What an ask wants back (today's `ASK_KINDS`; `info` is `notice`). */
export const ASK_KINDS = [
  'task',
  'yesno',
  'permission',
  'choice',
  'review',
  'notice',
  'reply',
  'form',
  'input',
] as const;
export const AskKindSchema = z.enum(ASK_KINDS);
export type AskKind = z.infer<typeof AskKindSchema>;

/** Where an ask is in its life (§2.1). `archived` keeps only its last version (R1). */
export const ASK_STATES = ['open', 'answered', 'dismissed', 'archived'] as const;
export const AskStateSchema = z.enum(ASK_STATES);
export type AskState = z.infer<typeof AskStateSchema>;

/** Who the ask waits on, derived from state: `owner` (needs you) or `ferret` (resting on its ferret's turn). */
export const AskWaitingSchema = z.enum(['owner', 'ferret']);
export type AskWaiting = z.infer<typeof AskWaitingSchema>;

/** 0 = low … 3 = interrupt now. Open asks sort by it first. */
export const AskUrgencySchema = z.number().int().min(0).max(3);

/** What an ask is ABOUT: a task, a loop, a ferret, or the machine itself. A task or loop ask names the ref (`F12`, `L3`). */
export const AskAboutSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('task'), ref: z.string().regex(/^F[1-9][0-9]*$/u) }),
  z.strictObject({ kind: z.literal('loop'), ref: z.string().regex(/^L[1-9][0-9]*$/u) }),
  z.strictObject({ kind: z.literal('ferret'), ref: z.string().min(1).max(128) }),
  z.strictObject({ kind: z.literal('machine') }),
]);
export type AskAbout = z.infer<typeof AskAboutSchema>;

export const AskOptionSchema = z.strictObject({
  label: oneLine(MAX_OPTION),
  description: oneLine(MAX_OPTION_DETAIL).optional(),
});
export type AskOption = z.infer<typeof AskOptionSchema>;

export const RAISERS = ['human', 'agent', 'daemon'] as const;
export const RaisedBySchema = z.enum(RAISERS);
export type RaisedBy = z.infer<typeof RaisedBySchema>;

/** What a raise carries. */
export const RaiseInputSchema = z
  .strictObject({
    kind: AskKindSchema,
    title: oneLine(MAX_TITLE),
    why: z.string().trim().min(1).max(MAX_WHY),
    recommendation: z.string().trim().min(1).max(MAX_WHY).optional(),
    howToResolve: z.string().trim().min(1).max(MAX_WHY).optional(),
    context: z.string().max(MAX_CONTEXT).optional(),
    options: z.array(AskOptionSchema).min(2).max(MAX_OPTIONS).optional(),
    fields: z.array(AgendaFormFieldSchema).min(1).optional(),
    urgency: AskUrgencySchema.default(1),
    about: AskAboutSchema.default({ kind: 'machine' }),
    /** The ferret raising it (its own asks are the only ones it may touch). A daemon or owner raise names none. */
    from: z.string().min(1).max(128).optional(),
    raisedBy: RaisedBySchema,
  })
  .superRefine((input, context) => {
    if ((input.kind === 'form') !== (input.fields !== undefined))
      context.addIssue({ code: 'custom', path: ['fields'], message: 'a form names its fields, and only a form' });
    if ((input.kind === 'choice') !== (input.options !== undefined))
      context.addIssue({ code: 'custom', path: ['options'], message: 'a choice names its options, and only a choice' });
    const labels = (input.options ?? []).map(option => option.label);
    if (new Set(labels).size !== labels.length)
      context.addIssue({ code: 'custom', path: ['options'], message: 'option labels must be unique' });
    if (input.raisedBy === 'agent' && input.from === undefined)
      context.addIssue({ code: 'custom', path: ['from'], message: 'an agent raise names its ferret' });
  });
export type RaiseInput = z.input<typeof RaiseInputSchema>;
export type RaiseParsed = z.output<typeof RaiseInputSchema>;

export const ANSWER_EFFECTS = [
  'choose',
  'approve',
  'reject',
  'good',
  'clarify',
  'done',
  'needs-info',
  'dismiss',
] as const;
export const AnswerEffectSchema = z.enum(ANSWER_EFFECTS);
export type AnswerEffect = z.infer<typeof AnswerEffectSchema>;

/** One answer. Never a secret: an input ask's value goes to its target through the Vault, never through here. */
export const AnswerInputSchema = z.strictObject({
  effect: AnswerEffectSchema,
  choice: oneLine(MAX_OPTION).optional(),
  text: z.string().trim().min(1).max(MAX_WHY).optional(),
  /** A form's plain values, by field id. */
  values: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u), z.string().max(MAX_WHY)).optional(),
  /** The ask's `version` the answerer read: refused `ask_changed` once the ferret replaced the ask. */
  version: z.number().int().positive().optional(),
});
export type AnswerInput = z.infer<typeof AnswerInputSchema>;

/** Why an ask closed without an answer. */
export const CLOSE_REASONS = ['withdrawn', 'superseded', 'source-gone', 'expired', 'dismissed'] as const;
export const CloseReasonSchema = z.enum(CLOSE_REASONS);
export type CloseReason = z.infer<typeof CloseReasonSchema>;

export const CloseInputSchema = z.strictObject({
  reason: CloseReasonSchema,
  note: z.string().max(MAX_CONTEXT).optional(),
});
export type CloseInput = z.infer<typeof CloseInputSchema>;

/** Snooze needs a future instant; unsnooze is `until: null`. */
export const SnoozeInputSchema = z.strictObject({ until: InstantSchema.nullable() });
export type SnoozeInput = z.infer<typeof SnoozeInputSchema>;
