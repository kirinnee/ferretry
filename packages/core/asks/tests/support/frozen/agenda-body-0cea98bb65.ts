import { z } from 'zod';

/**
 * A FROZEN COPY of what the build at 0cea98bb65 accepts as an agenda document (`AgendaBodySchema` of contract/v2/topics.ts and what it
 * stands on), written out so that no later change to the live schemas can move it. The one-door proof asks: does every item the new build
 * writes project to something THIS accepts? Copied, never imported: if the live file changes, this one is still the old build.
 */

const MAX_TITLE = 240;
const MAX_WHY = 2_048;
const MAX_CONTEXT = 64_000;
const MAX_OPTIONS = 12;
const MAX_OPTION = 120;
const MAX_OPTION_DETAIL = 240;
const MAX_AGENDA_FIELDS = 12;
const MAX_QUESTION = 600;

const storable = (value: string): boolean => !value.includes('\u0000') && value.isWellFormed();
const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/u, 'one line')
    .refine(storable);
const singleLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/u);
const prose = (max: number) => z.string().trim().min(1).max(max);
const SLUG = /^[a-z][a-z0-9-]{0,39}$/u;

const AskOption = z.strictObject({
  label: singleLine(MAX_OPTION),
  description: singleLine(MAX_OPTION_DETAIL).optional(),
});

const FormField = z
  .strictObject({
    id: z
      .string()
      .trim()
      .min(1)
      .max(24)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/u),
    type: z.enum(['one', 'many', 'yesno', 'text']),
    label: prose(MAX_QUESTION),
    name: singleLine(40).optional(),
    options: z.array(AskOption).min(2).max(12).optional(),
    recommended: z.array(singleLine(MAX_OPTION)).min(1).max(12).optional(),
    required: z.boolean().optional(),
  })
  .superRefine((value, context) => {
    const issue = (message: string, path: string) => context.addIssue({ code: 'custom', message, path: [path] });
    const labels = (value.options ?? []).map(option => option.label.trim());
    if (value.type === 'one' || value.type === 'many') {
      if (value.options === undefined) issue('options', 'options');
      if (new Set(labels).size !== labels.length) issue('labels', 'options');
    } else if (value.options !== undefined) issue('no options', 'options');
    const picks = value.recommended ?? [];
    const allowed = value.type === 'yesno' ? ['Yes', 'No'] : labels;
    if (value.type === 'text' && picks.length > 0) issue('text recommends nothing', 'recommended');
    else if (value.type !== 'many' && picks.length > 1) issue('one recommendation', 'recommended');
    else if (picks.some(pick => !allowed.includes(pick.trim())))
      issue('a recommendation names an option', 'recommended');
  })
  .refine(field => /^[a-z][a-z0-9_]{0,31}$/u.test(field.id));

const ChoiceOption = z.strictObject({
  id: z.string().regex(SLUG),
  label: oneLine(MAX_OPTION),
  detail: oneLine(MAX_OPTION_DETAIL).optional(),
});

const Action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('got-it') }),
  z.strictObject({ type: z.literal('later') }),
  z
    .strictObject({
      type: z.literal('choice'),
      options: z.array(ChoiceOption).min(2).max(MAX_OPTIONS),
      recommended: z.string().regex(SLUG),
      why: prose(MAX_WHY).refine(storable),
    })
    .superRefine((action, context) => {
      const ids = action.options.map(option => option.id);
      if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', path: ['options'], message: 'ids' });
      const labels = action.options.map(option => option.label);
      if (new Set(labels).size !== labels.length)
        context.addIssue({ code: 'custom', path: ['options'], message: 'labels' });
      if (!ids.includes(action.recommended))
        context.addIssue({ code: 'custom', path: ['recommended'], message: 'recommended' });
    }),
  z
    .strictObject({ type: z.literal('form'), fields: z.array(FormField).min(1).max(MAX_AGENDA_FIELDS) })
    .superRefine((action, context) => {
      const ids = action.fields.map(field => field.id);
      if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', path: ['fields'], message: 'ids' });
    }),
]);

const RoundWrite = z.strictObject({ action: Action, after: prose(MAX_WHY).refine(storable) });

const Artifact = z.strictObject({ kind: z.enum(['spec', 'plan', 'result']), title: oneLine(120), ref: oneLine(512) });
const Links = z.strictObject({
  tasks: z
    .array(z.string().regex(/^[BFIC][1-9][0-9]{0,8}$/u))
    .max(50)
    .default([]),
  artifacts: z.array(Artifact).max(20).default([]),
});

/** The agenda document as the build at 0cea98bb65 accepts it (`AgendaBodySchema`). */
export const FrozenAgendaBodySchema = z.strictObject({
  title: oneLine(MAX_TITLE),
  topic: z.string().regex(/^A[1-9][0-9]{0,14}$/u),
  premise: prose(MAX_WHY).refine(storable),
  context: z.string().max(MAX_CONTEXT).refine(storable).default(''),
  whereWeAre: prose(MAX_CONTEXT).refine(storable),
  rounds: z.array(RoundWrite).min(1).max(20),
  links: Links.default({ tasks: [], artifacts: [] }),
});
